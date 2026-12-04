// Projects list + project detail (Task 5.1) HTML prototypes on the foundation v2 tokens and helpers.
// Every company, project, person and amount below is invented.
import { icon, page, safeBottom } from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabScreen, topBar, TABBAR_H } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

// ---------- Strings (key -> [uk, en]); every visible screen string comes from here ----------
export const strings = {
  title: ['Проєкти', 'Projects'],
  add: ['Новий проєкт', 'New project'],
  search: ['Компанія або проєкт', 'Company or project'],
  stActive: ['Статус: активні', 'Status: active'],
  stPendingF: ['Статус: на підтвердженні', 'Status: pending approval'],
  stArchiveF: ['Статус: архів', 'Status: archive'],
  tabsLabel: ['Фільтр проєктів за статусом', 'Filter projects by status'],
  tabActive: ['Активні', 'Active'],
  tabPending: ['На підтвердженні', 'Pending approval'],
  tabRejected: ['Відхилені', 'Rejected'],
  tabArchive: ['Архів', 'Archive'],
  respAll: ['Відповідальний: усі', 'Owner: all'],
  sortCompany: ['За компанією', 'By company'],
  sortLabel: ['Сортування', 'Sort'],
  pillDrop: ['З дропом', 'With a drop'],
  pillPending: ['Очікує рішення', 'Awaiting decision'],
  pillRejected: ['Відхилений', 'Rejected'],
  pillArchived: ['В архіві', 'Archived'],
  colProject: ['Проєкт', 'Project'],
  colSenior: ['Сеньйор', 'Senior'],
  colJuniors: ['Джуніори', 'Juniors'],
  colRate: ['Ставка', 'Rate'],
  colStart: ['Старт', 'Start'],
  colStatus: ['Статус', 'Status'],
  shown: ['Показано 6 з 6', 'Showing 6 of 6'],
  loading: ['Завантаження проєктів', 'Loading projects'],
  emptyTitle: ['Проєктів поки немає', 'No projects yet'],
  emptyText: [
    'Створіть перший проєкт, щоб призначити сеньйора й джуніорів.',
    'Create the first project to assign a senior and juniors.',
  ],
  emptyReadText: [
    'Тут з’являться проєкти, до яких вас додасть адміністратор.',
    'Projects an administrator adds you to will appear here.',
  ],
  noMatchTitle: ['Нічого не знайдено', 'Nothing found'],
  noMatchText: ['Пошук «оптика» серед активних', 'Search «оптика» among active'],
  resetFilters: ['Скинути фільтри', 'Reset filters'],
  errorTitle: ['Не вдалося завантажити проєкти', 'Could not load projects'],
  errorText: [
    'Сервер не відповів. Нічого не змінено. Спробуйте ще раз.',
    'The server did not respond. Nothing changed. Try again.',
  ],
  retry: ['Повторити', 'Retry'],
  offline: [
    'Немає з’єднання. Показано останні завантажені проєкти. Зміни зараз не збережуться.',
    'No connection. Showing the projects loaded last. Changes cannot be saved now.',
  ],
  teamlessTitle: ['У вас немає активної команди', 'You have no active team'],
  teamlessText: [
    'Створіть свою команду або приєднайтеся до команди дропа, щоб бачити проєкти.',
    'Create your own team or join a drop’s team to see projects.',
  ],
  teamlessAct: ['Створити або обрати команду', 'Create or choose a team'],
  // detail
  back: ['Проєкти', 'Projects'],
  more: ['Дії з проєктом', 'Project actions'],
  edit: ['Редагувати', 'Edit'],
  archiveAct: ['Архівувати', 'Archive'],
  secTabs: ['Розділи проєкту', 'Project sections'],
  tOverview: ['Огляд', 'Overview'],
  tTeam: ['Склад', 'Team'],
  tFinance: ['Фінанси', 'Finance'],
  hDetails: ['Деталі проєкту', 'Project details'],
  hShares: ['Частки', 'Shares'],
  hNotes: ['Загальні нотатки', 'General notes'],
  readMore: ['Читати повністю', 'Read in full'],
  kCompany: ['Компанія', 'Company'],
  kProject: ['Проєкт', 'Project'],
  kRate: ['Ставка', 'Rate'],
  kPay: ['Тип оплати', 'Payment type'],
  kStart: ['Старт', 'Start'],
  kDomain: ['Домен', 'Domain'],
  kSeniorShare: ['Частка сеньйора', 'Senior share'],
  kDropShare: ['Частка дропа', 'Drop share'],
  byDefault: ['за замовчуванням', 'default'],
  override: ['для цього проєкту', 'for this project'],
  payMonthly: ['Щомісячно', 'Monthly'],
  rSenior: ['Сеньйор', 'Senior'],
  rJunior: ['Джуніор', 'Junior'],
  rDrop: ['Дроп', 'Drop'],
  addMember: ['Додати до складу', 'Add to team'],
  removeMember: ['Прибрати', 'Remove'],
  leftHead: ['Залишили проєкт', 'Left the project'],
  leftOn: ['Вийшов', 'Left on'],
  hSplit: ['Розподіл доходу на прикладі', 'Income split, an example'],
  splitBase: ['Дохід проєкту', 'Project income'],
  splitSenior: ['Сеньйору, 30%', 'To the senior, 30%'],
  splitDrop: ['Дропу, 10%', 'To the drop, 10%'],
  splitPartners: ['Двом партнерам, порівну', 'To the two partners, equally'],
  hTxns: ['Транзакції проєкту', 'Project transactions'],
  cType: ['Тип', 'Type'],
  cParty: ['Сторони', 'Parties'],
  cAmount: ['Сума', 'Amount'],
  cDate: ['Дата', 'Date'],
  cStatus: ['Статус', 'Status'],
  tIncome: ['Дохід', 'Income'],
  tPayout: ['Виплата', 'Payout'],
  sDone: ['Проведено', 'Completed'],
  sWait: ['Очікує', 'Pending'],
  // senior share proposal (money: confirm with a label/value grid)
  propTitle: ['Адміністратор пропонує нову частку', 'The administrator proposes a new share'],
  was: ['Було', 'Was'],
  becomes: ['Стане', 'Becomes'],
  propNote: [
    'Діє попередня частка, поки ви не підтвердите нову.',
    'The previous share applies until you confirm the new one.',
  ],
  confirm: ['Підтвердити', 'Confirm'],
  reject: ['Відхилити', 'Reject'],
  // rate change confirm (money)
  rateTitle: ['Змінити ставку проєкту?', 'Change the project rate?'],
  rateNote: [
    'Нова ставка діє для транзакцій від сьогодні.',
    'The new rate applies to transactions from today.',
  ],
  save: ['Зберегти', 'Save'],
  cancel: ['Скасувати', 'Cancel'],
  // archive confirm (ADMIN): today's ArchiveConfirmDialog, restyled; no undo (members get detached)
  archTitle: ['Архівувати проєкт', 'Archive the project'],
  archText: [
    'Проєкт піде в архів, від нього буде відвʼязано 2 активних джуніорів. Сеньйор і команда в архів не підуть. Фінансова історія (транзакції, рахунки) залишається доступною.',
    'The project goes to the archive, and 2 active juniors get detached from it. The senior and the team stay. The financial history (transactions, invoices) stays available.',
  ],
  kProjectName: ['Проєкт', 'Project'],
  kDetached: ['Відвʼяжуться', 'Get detached'],
  archPending: [
    'Незакриті транзакції, що чекають виплати (2). Вони залишаться в системі і підлягатимуть виплаті.',
    'Open transactions awaiting payout (2). They stay in the system and will still be paid.',
  ],
  archType: ['Для підтвердження введіть назву проєкту', 'To confirm, type the project name'],
  archiveAct2: ['Архівувати', 'Archive'],
  // create
  newTitle: ['Новий проєкт', 'New project'],
  fCompany: ['Компанія', 'Company'],
  fName: ['Назва проєкту', 'Project name'],
  fRate: ['Ставка, USD', 'Rate, USD'],
  fPay: ['Тип оплати', 'Payment type'],
  fSenior: ['Сеньйор', 'Senior'],
  fStart: ['Дата старту', 'Start date'],
  payHint: ['Змінює лише адміністратор.', 'Only an administrator changes it.'],
  create: ['Створити', 'Create'],
  close: ['Закрити', 'Close'],
}
const S = strings
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`

// ---------- Data (invented) ----------
// st: '' active | pillPending | pillRejected | pillArchived; jn: juniors; drop: has a drop.
const P = (co, name, senior, jn, rate, start, more = {}) => ({
  co,
  name,
  senior,
  jn,
  rate,
  start,
  st: '',
  drop: false,
  ...more,
})
const ACTIVE = [
  P(
    'Альфа Ритейл',
    'Мобільний застосунок лояльності',
    'Олексій Коваленко',
    ['Ігор Сидоренко', 'Марта Демо'],
    '3 200 USD',
    '01.09.2026',
  ),
  P(
    'Бета Маркет',
    'Інтернет-магазин',
    'Андрій Приклад',
    ['Ірина Тест'],
    '2 400 USD',
    '15.07.2026',
    { drop: true },
  ),
  P(
    'Квант Лабс',
    'AI-асистент для підтримки клієнтів, друга фаза з голосовим каналом',
    'Олексій Коваленко',
    [],
    '4 100 USD',
    '03.11.2026',
  ),
  P(
    'Нордлайн Освіта',
    'Платформа курсів',
    'Ганна Шевчук',
    ['Олег Демо', 'Денис Мороз', 'Софія Ліс'],
    '2 950 USD',
    '20.05.2026',
  ),
  P(
    'Орбіта Лоджистик',
    'Трекінг вантажів',
    'Андрій Приклад',
    ['Марта Демо'],
    '1 800 USD',
    '11.10.2026',
    { drop: true },
  ),
  P(
    'Сігма Health',
    'Запис до лікаря',
    'Ганна Шевчук',
    ['Ігор Сидоренко'],
    '3 000 USD',
    '02.08.2026',
  ),
]
const PENDING = [
  P(
    'Дельта Фуд',
    'Доставка обідів для офісів',
    'Олексій Коваленко',
    [],
    '2 200 USD',
    '01.12.2026',
    { st: 'pillPending' },
  ),
  P(
    'Ехо Медіа',
    'Аналітика публікацій',
    'Андрій Приклад',
    ['Ірина Тест'],
    '1 900 USD',
    '05.12.2026',
    { st: 'pillPending' },
  ),
]
const ARCHIVE = [
  P('Гамма Тревел', 'Пошук турів', 'Ганна Шевчук', ['Олег Демо'], '2 100 USD', '01.02.2026', {
    st: 'pillArchived',
  }),
  P('Зета Банк', 'Внутрішній портал', 'Андрій Приклад', [], '3 600 USD', '10.01.2026', {
    st: 'pillArchived',
  }),
]
const SENIOR_ROWS = ACTIVE.filter((p) => p.senior === 'Олексій Коваленко')
const ROLE = {
  ADMIN: {
    rows: ACTIVE,
    tabs: true,
    resp: true,
    add: true,
    finance: true,
    edit: true,
    remove: true,
  },
  SENIOR: {
    rows: SENIOR_ROWS,
    tabs: true,
    resp: false,
    add: false,
    finance: true,
    edit: false,
    remove: false,
  },
  HR: {
    rows: ACTIVE,
    tabs: false,
    resp: true,
    add: true,
    finance: false,
    edit: true,
    remove: false,
  },
}
// Keys a role must never see (asserts.mjs: masked keys never render).
const FORBID = {
  ADMIN: ['teamlessTitle'],
  SENIOR: [
    'tabRejected',
    'tabArchive',
    'stArchiveF',
    'respAll',
    'add',
    'edit',
    'archiveAct',
    'addMember',
    'removeMember',
    'newTitle',
  ],
  HR: [
    'archiveAct',
    'tFinance',
    'hSplit',
    'hTxns',
    'tabsLabel',
    'stActive',
    'removeMember',
    'propTitle',
    'tabPending',
    'tabArchive',
  ],
}
const TONE = { pillPending: 'warn', pillRejected: 'err', pillArchived: '', pillDrop: '' }

// ---------- CSS ----------
const CSS = `
.prj{display:grid;grid-template-columns:40px minmax(0,1fr) max-content;column-gap:12px;row-gap:2px;align-items:start;min-height:72px;padding:12px 16px;position:relative;color:inherit;text-decoration:none}
.prj::after{content:'';position:absolute;left:68px;right:0;bottom:0;height:1px;background:var(--separator)}
.prj>.lg{grid-column:1;grid-row:1 / span 3}
.prj>.co{grid-column:2;grid-row:1;font-size:16px;line-height:22px;font-weight:600;overflow-wrap:anywhere;min-width:0}
.prj>.rt{grid-column:3;grid-row:1;font-size:15px;line-height:22px;white-space:nowrap;font-variant-numeric:tabular-nums;text-align:right}
.prj>.nm{grid-column:2;grid-row:2;font-size:14px;line-height:20px;color:var(--muted-fg);overflow-wrap:anywhere;min-width:0}
.prj>.ps{grid-column:3;grid-row:2;display:flex;justify-content:flex-end;min-height:20px}
.prj>.pp{grid-column:2 / 4;grid-row:3;display:flex;gap:12px;align-items:center;font-size:13px;line-height:18px;color:var(--muted-fg);white-space:nowrap;min-width:0}
.pp .who{display:inline-flex;gap:4px;align-items:center;min-width:0}
.narrow .prj{padding:12px;column-gap:10px;grid-template-columns:36px minmax(0,1fr) max-content}
.narrow .prj::after{left:58px}
.logo{width:40px;height:40px;border-radius:10px;display:grid;place-items:center;font-size:15px;font-weight:700;background:var(--surface);border:1px solid var(--border);color:var(--fg)}
.narrow .prj .logo{width:36px;height:36px}
.pill.sm{min-height:20px;height:20px;line-height:18px;padding:0 6px;font-size:12px;border-radius:6px;white-space:nowrap}
.sk{display:inline-block}
.chiprow{display:flex;flex-wrap:nowrap;gap:8px;padding:0 16px 6px;overflow-x:auto;scrollbar-width:none}
.chiprow>*{flex:none}
.chip{display:inline-flex;align-items:center;gap:4px;height:44px;padding:0 14px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;background:var(--surface);color:var(--fg);border:1px solid var(--border)}
.chip.on{background:var(--yellow-subtle);border-color:oklch(0.32 0.06 85)}
.srch{display:flex;align-items:center;gap:8px;height:44px;border-radius:12px;background:var(--surface);padding:0 12px;color:var(--muted-fg);font-size:16px}
.foot{display:flex;flex-direction:column;align-items:center;gap:8px;padding:16px}
.panelhead{display:flex;align-items:center;gap:8px;height:56px;padding:0 8px 0 20px;border-bottom:1px solid var(--border);flex:none}
dl[data-keytrack]{margin:0}
dl[data-keytrack]>.kv{display:grid;grid-template-columns:136px minmax(0,1fr);column-gap:16px;padding:10px 0;font-size:15px;line-height:20px;border-bottom:1px solid var(--separator)}
dl[data-keytrack]>.kv:last-child{border-bottom:0}
dl[data-keytrack]>.kv>dt{color:var(--muted-fg)}
dl[data-keytrack]>.kv>dd{margin:0;overflow-wrap:anywhere}
.sec{border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);padding:4px 16px}
.sech{display:flex;align-items:center;gap:8px;min-height:44px;padding:8px 0 0}
.seg{display:flex;gap:4px;padding:3px;border-radius:12px;background:var(--surface);border:1px solid var(--border)}
.seg>a{flex:1;min-height:44px;display:grid;place-items:center;border-radius:9px;font-size:15px;font-weight:500;color:var(--muted-fg);text-decoration:none;white-space:nowrap;padding:0 10px}
.seg>a[aria-current]{background:var(--raised);color:var(--fg)}
.desk .seg{display:inline-flex}.desk .seg>a{min-height:32px;font-size:14px;flex:none}
.mem{display:grid;grid-template-columns:36px minmax(0,1fr) 112px;column-gap:12px;align-items:center;min-height:56px;padding:6px 0;border-bottom:1px solid var(--separator)}
.mem:last-child{border-bottom:0}
.av{width:36px;height:36px;border-radius:18px;display:grid;place-items:center;background:var(--surface);border:1px solid var(--border);font-size:13px;font-weight:600}
.grid3{display:grid;grid-template-columns:minmax(0,1fr) 88px 88px;column-gap:16px;padding:10px 0;font-size:15px;line-height:20px;border-bottom:1px solid var(--separator)}
.grid3:last-child{border-bottom:0}
.grid3>:nth-child(n+2){text-align:right;font-variant-numeric:tabular-nums}
.grid3.two{grid-template-columns:minmax(0,1fr) 128px}
.tbl th{position:sticky;top:0;background:var(--card);font-size:12px;font-weight:600;color:var(--muted-fg);height:36px;padding:0 12px;border-bottom:1px solid var(--border);white-space:nowrap;text-align:left}
.tbl td{padding:10px 12px;border-bottom:1px solid var(--separator);overflow-wrap:anywhere;vertical-align:top;font-size:14px;line-height:20px}
.tbl .r{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.clamp{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
`
const initials = (s) =>
  s
    .split(' ')
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
const logo = (p) => `<span class="logo lg" data-fixture aria-hidden="true">${initials(p.co)}</span>`
const pill = (k, cls = 'sm') => `<span class="pill ${TONE[k]} ${cls}">${c(k)}</span>`
// The people line: one line, never wraps. Senior name, then the junior count as «+N» (names live in the detail).
const people = (p) =>
  `<span class="pp"><span class="who">${icon('user', { size: 14 })}${fx(p.senior)}</span><span class="who">${icon('users', { size: 14 })}${fx(String(p.jn.length), 'class="num"')}</span>${p.drop ? pill('pillDrop') : ''}</span>`

function prjRow(p) {
  const status = p.st ? pill(p.st) : ''
  return `<a href="#project" class="prj" data-trow>${logo(p)}${fx(p.co, 'class="co"')}${fx(p.rate, 'class="rt"')}${fx(p.name, 'class="nm"')}<span class="ps">${status}</span>${people(p)}</a>`
}
const skRow = (i) =>
  `<div class="prj" data-trow aria-hidden="true"><span class="logo lg sk" style="border:0"></span><span class="co"><span class="sk" style="width:${[150, 120, 170][i % 3]}px;height:14px"></span></span><span class="rt"><span class="sk" style="width:64px;height:12px"></span></span><span class="nm"><span class="sk" style="width:${[190, 140, 160][i % 3]}px;height:12px"></span></span><span class="ps"></span><span class="pp"><span class="sk" style="width:150px;height:10px"></span></span></div>`
const list = (rows) => `<div data-list>${rows.map(prjRow).join('')}</div>`

// ---------- Toolbar (phone and tablet) ----------
function toolbar({ role = 'ADMIN', q = '', st = 'stActive' } = {}) {
  const r = ROLE[role]
  const search = `<div style="padding:4px 16px 10px"><div class="srch" role="searchbox" aria-label="${S.search[0]}">${icon('search', { size: 18 })}${q ? fx(q, 'style="color:var(--fg)"') : c('search')}</div></div>`
  const chip = (k, on = false) =>
    `<span class="chip${on ? ' on' : ''}" role="button" aria-haspopup="listbox">${c(k)}${icon('chevron-down', { size: 15 })}</span>`
  const sortChip = `<span class="chip" role="button" aria-haspopup="listbox" aria-label="${S.sortLabel[0]}: ${S.sortCompany[0]}">${icon('arrow-up-down', { size: 15 })}${c('sortCompany')}</span>`
  return `${search}<div class="chiprow">${r.tabs ? chip(st, st !== 'stActive') : ''}${r.resp ? chip('respAll') : ''}${sortChip}</div>`
}
const stateBlock = ({ ic, tone = 'var(--muted-fg)', title, text, action = '', alert = false }) =>
  `<div ${alert ? 'role="alert"' : ''} class="col" style="align-items:center;text-align:center;gap:6px;padding:48px 32px 24px">
  <span style="width:52px;height:52px;border-radius:16px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 24 })}</span>
  ${c(title, 'div', 'class="t-head" style="margin-top:10px"')}${text ? c(text, 'div', 'class="t-foot muted" style="max-width:300px"') : ''}${action ? `<div style="margin-top:14px">${action}</div>` : ''}</div>`
const retryBtn = `<button type="button" class="btn secondary">${icon('rotate-cw', { size: 18 })}${c('retry')}</button>`
const resetBtn = `<button type="button" class="btn secondary">${c('resetFilters')}</button>`
const teamBtn = `<button type="button" class="btn primary">${c('teamlessAct')}</button>`
const offlineBanner = `<div role="status" class="row" style="gap:8px;margin:0 12px 8px;padding:8px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px;align-items:flex-start"><span style="color:var(--warning);flex:none">${icon('wifi-off', { size: 16 })}</span>${c('offline')}</div>`
const footer = `<div class="foot">${c('shown', 'div', 'class="t-foot muted num" role="status"')}</div>`

function body(state, role = 'ADMIN') {
  const r = ROLE[role]
  switch (state) {
    case 'loading':
      return `${toolbar({ role })}<div role="status" aria-label="${S.loading[0]}">${[0, 1, 2, 3, 4].map(skRow).join('')}</div>`
    case 'empty':
      return `${toolbar({ role })}${stateBlock({ ic: 'briefcase', title: 'emptyTitle', text: r.add ? 'emptyText' : 'emptyReadText' })}`
    case 'filtered':
      return `${toolbar({ role, q: 'оптика' })}${stateBlock({ ic: 'search-x', title: 'noMatchTitle', text: 'noMatchText', action: resetBtn })}`
    case 'error':
      return `${toolbar({ role })}${stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: retryBtn, alert: true })}`
    case 'offline':
      return `${offlineBanner}${toolbar({ role })}${list(r.rows)}`
    case 'pending':
      return `${toolbar({ role, st: 'stPendingF' })}${list(PENDING)}`
    case 'archive':
      return `${toolbar({ role, st: 'stArchiveF' })}${list(ARCHIVE)}`
    case 'teamless':
      return stateBlock({
        ic: 'users',
        title: 'teamlessTitle',
        text: 'teamlessText',
        action: teamBtn,
      })
    default:
      return `${toolbar({ role })}${list(r.rows)}${footer}`
  }
}

// ---------- Detail (one body for every class; the identity block and the tabs never move) ----------
const PRJ = ACTIVE[1] // Бета Маркет, with a drop
const kv = (k, v) => `<div class="kv">${c(k, 'dt')}<dd>${v}</dd></div>`
const tabs = (role, on, desk = false) => {
  const r = ROLE[role]
  const t = (k) => `<a href="#${k}" ${k === on ? 'aria-current="page"' : ''}>${c(k)}</a>`
  const nav = `<nav class="seg" aria-label="${S.secTabs[0]}">${t('tOverview')}${t('tTeam')}${r.finance ? t('tFinance') : ''}</nav>`
  return desk ? `<div class="desk">${nav}</div>` : nav
}
const identity = (p = PRJ) =>
  `<div data-identity class="row" style="gap:14px;align-items:flex-start;padding:4px 0 14px">${logo(p).replace('class="logo lg"', 'class="logo" style="width:56px;height:56px;border-radius:14px;font-size:20px;flex:none"')}<div class="col grow" style="min-width:0;gap:4px">${fx(p.name, 'style="font-size:17px;line-height:24px;font-weight:500;overflow-wrap:anywhere"')}<div class="row" style="gap:6px;flex-wrap:wrap">${p.drop ? pill('pillDrop') : ''}${fx(p.rate, 'class="t-foot muted num"')}</div></div></div>`
const memRow = (name, rk, { remove = false, left = '' } = {}) =>
  `<div class="mem" data-trow><span class="av" data-fixture aria-hidden="true">${initials(name)}</span><span class="col" style="min-width:0">${fx(name, 'style="font-size:15px;line-height:20px;overflow-wrap:anywhere"')}${left ? `<span class="t-foot muted">${c('leftOn')} ${fx(left, 'class="num"')}</span>` : c(rk, 'span', 'class="t-foot muted"')}</span><span style="display:flex;justify-content:flex-end;min-width:44px">${remove ? `<button type="button" class="btn ghost" style="color:var(--destructive);padding:0 10px">${c('removeMember')}</button>` : ''}</span></div>`
function overview(role, { proposal = false } = {}) {
  const r = ROLE[role]
  const prop = proposal
    ? `<section class="sec" role="region" aria-label="${S.propTitle[0]}" style="border-color:oklch(0.32 0.06 85);background:var(--yellow-subtle)">${c('propTitle', 'div', 'class="t-head" style="padding:12px 0 4px"')}<div class="grid3" data-trow style="font-size:13px;color:var(--muted-fg)"><span></span>${c('was')}${c('becomes')}</div><div class="grid3" data-trow>${c('kSeniorShare')}${fx('30%', 'class="num"')}${fx('35%', 'class="num" style="font-weight:600"')}</div>${c('propNote', 'div', 'class="t-foot muted" style="padding:8px 0"')}<div class="row" style="gap:8px;padding:4px 0 12px"><button type="button" class="btn primary grow">${c('confirm')}</button><button type="button" class="btn secondary grow">${c('reject')}</button></div></section>`
    : ''
  const shares = `<section class="sec">${c('hShares', 'h2', 'class="t-over sech" style="margin:0"')}<dl data-keytrack>${kv('kSeniorShare', `${fx('30%', 'class="num"')} ${c('byDefault', 'span', 'class="muted t-foot"')}`)}${kv('kDropShare', `${fx('10%', 'class="num"')} ${c('override', 'span', 'class="muted t-foot"')}`)}</dl></section>`
  return `${prop}<section class="sec">${c('hDetails', 'h2', 'class="t-over sech" style="margin:0"')}<dl data-keytrack>${kv('kCompany', fx(PRJ.co))}${kv('kRate', fx(PRJ.rate, 'class="num"'))}${kv('kPay', c('payMonthly'))}${kv('kStart', fx(PRJ.start, 'class="num"'))}${kv('kDomain', fx('E-Commerce'))}</dl></section>${r.finance || role === 'ADMIN' ? shares : ''}<section class="sec">${c('hNotes', 'h2', 'class="t-over sech" style="margin:0"')}${fx('Клієнт просить щотижневий звіт у п’ятницю. Доступ до репозиторію видає їхній техлід, запит через спільний канал. Демо для клієнта щомісяця, перший вівторок.', 'class="clamp" style="font-size:15px;line-height:22px;padding:6px 0 4px"')}<div style="padding:0 0 8px"><button type="button" class="btn ghost" style="padding:0 8px;margin-left:-8px;color:var(--primary)">${c('readMore')}</button></div></section>`
}
function team(role) {
  const r = ROLE[role]
  const rm = r.remove
  return `<section class="sec"><div class="sech" style="justify-content:space-between">${c('tTeam', 'h2', 'class="t-over" style="margin:0"')}${r.edit ? `<button type="button" class="btn secondary" style="padding:0 12px">${icon('user-plus', { size: 16 })}${c('addMember')}</button>` : ''}</div><div>${memRow(PRJ.senior, 'rSenior')}${memRow('Ірина Тест', 'rJunior', { remove: rm })}${memRow('Денис Мороз', 'rDrop', { remove: rm })}</div></section>
  <section class="sec">${c('leftHead', 'h2', 'class="t-over sech" style="margin:0"')}<div>${memRow('Софія Ліс', 'rJunior', { left: '30.10.2026' })}</div></section>`
}
function finance(w) {
  const narrow = w < 640
  const split = `<section class="sec">${c('hSplit', 'h2', 'class="t-over sech" style="margin:0"')}<div>${[
    ['splitBase', '1000 USD'],
    ['splitSenior', '300 USD'],
    ['splitDrop', '100 USD'],
    ['splitPartners', '300 + 300 USD'],
  ]
    .map(([k, v]) => `<div class="grid3 two" data-trow>${c(k)}${fx(v, 'class="num"')}</div>`)
    .join('')}</div></section>`
  const tx = [
    ['tIncome', 'Бета Маркет', '2 400 USD', '01.11', 'sDone'],
    ['tPayout', 'Андрій Приклад', '−720 USD', '03.11', 'sDone'],
    ['tPayout', 'Денис Мороз', '−240 USD', '03.11', 'sWait'],
  ]
  const tbl = narrow
    ? `<div>${tx.map(([t, p, a, d, s]) => `<div class="grid3 two" data-trow><span class="col">${fx(p)}<span class="t-foot muted">${c(t)} ${fx(d, 'class="num"')}</span></span><span class="col" style="align-items:flex-end">${fx(a, 'class="num"')}<span class="pill sm ${s === 'sDone' ? 'ok' : 'warn'}">${c(s)}</span></span></div>`).join('')}</div>`
    : `<table class="tbl" style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0"><colgroup><col style="width:96px"><col><col style="width:120px"><col style="width:72px"><col style="width:120px"></colgroup><thead><tr><th scope="col">${c('cType')}</th><th scope="col">${c('cParty')}</th><th scope="col" style="text-align:right">${c('cAmount')}</th><th scope="col">${c('cDate')}</th><th scope="col">${c('cStatus')}</th></tr></thead><tbody>${tx.map(([t, p, a, d, s]) => `<tr data-trow><td>${c(t)}</td><td>${fx(p)}</td><td class="r">${fx(a)}</td><td class="num muted">${fx(d)}</td><td><span class="pill sm ${s === 'sDone' ? 'ok' : 'warn'}">${c(s)}</span></td></tr>`).join('')}</tbody></table>`
  return `${split}<section class="sec">${c('hTxns', 'h2', 'class="t-over sech" style="margin:0"')}${tbl}</section>`
}
function detailBody(role, tab, w, o = {}) {
  const content = tab === 'tTeam' ? team(role) : tab === 'tFinance' ? finance(w) : overview(role, o)
  const two = w >= 1440 && tab === 'tOverview'
  return `<div class="col" style="gap:12px;padding:0 16px 16px">${identity()}${tabs(role, tab, w >= 1024)}${two ? `<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;align-items:start"><div class="col" style="gap:12px">${overview(role, o)}</div><div class="col" style="gap:12px">${team(role)}</div></div>` : `<div class="col" style="gap:12px">${content}</div>`}</div>`
}

// ---------- Overlays ----------
const panelW = (w) => (w < 1024 ? 400 : w < 1440 ? 420 : 480)
const scrim = '<div class="scrim" style="z-index:70"></div>'
const field = (k, inner, hint = '') =>
  `<div style="padding:0 20px 2px">${c(k, 'div', 'class="t-foot muted" style="margin-bottom:6px"')}${inner}<div class="t-foot muted" style="min-height:18px;margin-top:4px">${hint ? c(hint) : ''}</div></div>`
const input = (v, ph = false) =>
  `<div role="textbox" class="row" style="height:48px;padding:0 12px;border-radius:12px;background:var(--surface);border:1px solid var(--input-border);font-size:16px">${fx(v, `class="grow${ph ? ' muted' : ''}"`)}</div>`
const pick = (v) =>
  `<div role="button" aria-haspopup="listbox" class="row" style="height:48px;padding:0 12px;border-radius:12px;background:var(--surface);border:1px solid var(--input-border);font-size:16px">${v}<span class="grow"></span>${icon('chevron-down', { size: 18 })}</div>`
const createBody = (role) =>
  `<div style="padding-top:8px">${field('fCompany', input('Тета Агро'))}${field('fName', input('Облік техніки на полях'))}${field('fRate', input('2 500'))}${field('fPay', pick(c('payMonthly')), role === 'ADMIN' ? '' : 'payHint')}${field('fSenior', pick(fx('Ганна Шевчук')))}${field('fStart', input('15.12.2026'))}</div>`
const createSheet = (w, role) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${S.newTitle[0]}" style="top:${w <= 320 ? 12 : 54}px;display:flex;flex-direction:column">
  <div class="grabber" aria-hidden="true"></div>
  <div class="sheethead" style="--side:100px"><div class="a"><button type="button" class="btn ghost" style="padding:0 8px;font-weight:400">${c('cancel')}</button></div>${c('newTitle', 'div', 'class="t"')}<div class="a r"></div></div>
  <div style="flex:1;min-height:0;overflow:hidden">${createBody(role)}</div><div style="padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary" style="width:100%">${c('create')}</button></div></div>`
const createPanel = (w, role) => {
  const touch = w < 1024
  return `<aside data-ov role="dialog" ${w < 1440 ? 'aria-modal="true"' : ''} aria-label="${S.newTitle[0]}" class="col" style="${w < 1440 ? 'position:absolute;right:0;top:0;bottom:0;z-index:75;box-shadow:-20px 0 60px oklch(0 0 0 / 0.5);' : 'flex:none;'}width:${panelW(w)}px;background:var(--popover);border-left:1px solid var(--border)">
  <div class="panelhead" data-panehead>${c('newTitle', 'div', 'class="grow t-head"')}<button type="button" class="iconbtn" aria-label="${S.close[0]}" style="width:${touch ? 44 : 36}px;height:${touch ? 44 : 36}px">${icon('x', { size: 18 })}</button></div>
  <div style="flex:1;min-height:0;overflow:hidden">${createBody(role)}</div>
  <div class="row" style="gap:8px;padding:12px 20px;border-top:1px solid var(--border);justify-content:flex-end"><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px">${c('cancel')}</button><button type="button" class="btn primary" style="min-height:${touch ? 44 : 36}px">${c('create')}</button></div></aside>`
}
// Rate change (money): a label/value grid «Було / Стане».
const rateBody = () =>
  `${c('rateTitle', 'div', 'class="t-head" style="padding:0 20px"')}<div style="padding:8px 20px"><div class="grid3" data-trow style="font-size:13px;color:var(--muted-fg)"><span></span>${c('was')}${c('becomes')}</div><div class="grid3" data-trow>${c('kRate')}${fx('2 400 USD', 'class="num"')}${fx('2 700 USD', 'class="num" style="font-weight:600"')}</div></div>${c('rateNote', 'div', 'class="t-foot muted" style="padding:0 20px 4px"')}`
const rateSheet = (w) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S.rateTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${rateBody()}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary">${c('save')}</button><button type="button" class="btn secondary">${c('cancel')}</button></div></div>`
const rateDialog = (touch) =>
  `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${S.rateTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${rateBody()}<div class="row" style="gap:8px;padding:12px 20px 0;justify-content:flex-end"><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px">${c('cancel')}</button><button type="button" class="btn primary" style="min-height:${touch ? 44 : 36}px">${c('save')}</button></div></div>`
// Archive (ADMIN): today's confirm, restyled. Typed name, impact as a label/value grid, pending payouts.
const archBody = () =>
  `${c('archTitle', 'div', 'class="t-head" style="padding:0 20px"')}${c('archText', 'div', 'class="t-foot muted" style="padding:4px 20px 0"')}<dl data-keytrack style="padding:8px 20px 0">${kv('kProjectName', fx(PRJ.name))}${kv('kDetached', fx('Марко Тест, Ліна Приклад'))}</dl>
  <div style="margin:8px 20px 0;padding:10px 12px;border-radius:12px;border:1px solid oklch(0.4 0.1 25 / 0.5);background:oklch(0.25 0.05 25 / 0.35)">${c('archPending', 'div', 'class="t-foot" style="font-weight:500"')}<div class="col" style="gap:4px;margin-top:6px">${['Виплата, Марко Тест', 'Виплата, Ліна Приклад'].map((n, i) => `<div class="row" style="gap:8px;font-size:14px">${fx(n, 'class="grow"')}${fx(['1 200 USD', '850 USD'][i], 'class="num" style="flex:none"')}</div>`).join('')}</div></div>
  <div style="padding:12px 20px 4px">${c('archType', 'label', 'class="t-foot muted" for="arch-name" style="display:block;margin-bottom:6px"')}<div id="arch-name" role="textbox" aria-label="${S.archType[0]}" class="row" style="height:48px;padding:0 12px;border-radius:12px;background:var(--surface);border:1px solid var(--input-border);font-size:16px">${fx(PRJ.name)}</div></div>`
const archSheet = (w) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S.archTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${archBody()}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn secondary" style="color:var(--destructive)">${c('archiveAct2')}</button><button type="button" class="btn secondary" style="font-weight:700">${c('cancel')}</button></div></div>`
const archDialog = (touch) =>
  `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${S.archTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:480px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${archBody()}<div class="row" style="gap:8px;padding:12px 20px 0;justify-content:flex-end"><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px">${c('cancel')}</button><button type="button" class="btn secondary" style="min-height:${touch ? 44 : 36}px;color:var(--destructive)">${c('archiveAct2')}</button></div></div>`

// ---------- Phone (< 640) ----------
const addFab = (w) =>
  `<button type="button" class="fab" aria-label="${S.add[0]}" style="bottom:${TABBAR_H + safeBottom(w) + 16}px">${icon('plus', { size: 26, stroke: 2.4 })}</button>`
const h1Large = (html) =>
  html.replace(
    /<div class="t-large">([^<]*)<\/div>/,
    '<h1 class="t-large" style="margin:0">$1</h1>',
  )
function phoneFrame(w, h, { role = 'ADMIN', state = 'list', overlay = '' }) {
  const html = tabScreen({
    w,
    h,
    role,
    active: '/projects',
    title: S.title[0],
    body: `<div data-screen>${body(state, role)}</div>`,
    overlay: overlay + (ROLE[role].add && state !== 'teamless' ? addFab(w) : ''),
    showFab: false,
    search: false,
  })
  return h1Large(html)
}
const moreBtn = (touch = true) =>
  `<button type="button" class="iconbtn" aria-haspopup="menu" aria-label="${S.more[0]}" style="width:${touch ? 44 : 36}px;height:${touch ? 44 : 36}px">${icon('ellipsis', { size: 20 })}</button>`
function phoneDetail(w, h, { role = 'ADMIN', tab = 'tOverview', overlay = '', o = {} }) {
  const r = ROLE[role]
  const html = tabScreen({
    w,
    h,
    role,
    active: '/projects',
    title: PRJ.co,
    body: `<div data-screen>${detailBody(role, tab, w, o)}</div>`,
    overlay,
    showFab: false,
    search: false,
  })
  const bar = topBar({ back: true, search: false, bell: false, trailing: r.edit ? moreBtn() : '' })
  return h1Large(html.replace(topBar({ search: false }), bar))
}

// ---------- Tablet (640-1023): rail + one pane ----------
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
  ${ROLE[role].add ? `<div aria-label="${S.add[0]}" role="button" style="width:52px;height:52px;border-radius:16px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;margin-bottom:10px">${icon('plus', { size: 24, stroke: 2.4 })}</div>` : '<div style="height:62px"></div>'}
  ${shown.map((d) => item(d, d === '/projects', DEST[d].label, DEST[d].icon)).join('')}${item('more', false, 'Ще', 'ellipsis')}
  <div style="flex:1"></div></nav>`
}
function tabletFrame(w, h, { role = 'ADMIN', state = 'list', overlay = '', detail = null }) {
  const head = detail
    ? `<div class="row" style="height:56px;padding:0 8px;flex:none;gap:4px"><button type="button" class="iconbtn" aria-label="${S.back[0]}">${icon('chevron-left', { size: 24 })}</button><h1 class="grow t-title" style="margin:0">${PRJ.co}</h1>${ROLE[role].edit ? moreBtn() : ''}</div>`
    : `<div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><h1 class="grow t-title" style="margin:0">${S.title[0]}</h1><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>`
  const inner = detail ? detailBody(role, detail.tab, w, detail.o) : body(state, role)
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(role, h)}
  <section aria-label="${S.title[0]}" class="col grow" style="min-width:0">${head}
  <div data-screen style="flex:1;min-height:0;overflow:hidden;max-width:680px">${inner}</div></section>${overlay}</div>
  <div class="homebar" style="width:180px"></div></div>`
}

// ---------- Desktop (>= 1024) ----------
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
            const on = d === '/projects'
            return `<div class="row" ${on ? 'aria-current="page"' : ''} style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:${on ? 600 : 500};${on ? 'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary)' : 'color:var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(DEST[d].icon, { size: 17 })}</span><span class="grow">${DEST[d].label}</span></div>`
          })
          .join('')}`,
    )
    .join('')}<div style="flex:1"></div></nav>`
}
function deskToolbar({ role = 'ADMIN', q = '', tab = 'tabActive', count = true }) {
  const r = ROLE[role]
  const t = (k) => `<a href="#${k}" ${k === tab ? 'aria-current="page"' : ''}>${c(k)}</a>`
  const seg = r.tabs
    ? `<nav class="seg" aria-label="${S.tabsLabel[0]}">${t('tabActive')}${t('tabPending')}${role === 'ADMIN' ? t('tabRejected') + t('tabArchive') : ''}</nav>`
    : ''
  const dd = (k) =>
    `<button type="button" class="row" aria-haspopup="listbox" style="gap:4px;height:32px;padding:0 10px;border-radius:8px;font-size:13px;white-space:nowrap;background:none;border:1px solid var(--input-border);color:var(--muted-fg)">${c(k)}${icon('chevron-down', { size: 13 })}</button>`
  return `${seg ? `<div class="desk">${seg}</div>` : ''}<div class="row" style="gap:8px;flex:none;flex-wrap:wrap"><span class="row" role="searchbox" aria-label="${S.search[0]}" style="gap:8px;height:32px;width:280px;padding:0 10px;border-radius:8px;background:var(--surface);border:1px solid var(--input-border);color:var(--muted-fg);font-size:13px">${icon('search', { size: 14 })}${q ? fx(q, 'class="grow" style="color:var(--fg)"') : c('search', 'span', 'class="grow"')}</span>${r.resp ? dd('respAll') : ''}<button type="button" class="row" aria-haspopup="listbox" aria-label="${S.sortLabel[0]}: ${S.sortCompany[0]}" style="gap:4px;height:32px;padding:0 10px;border-radius:8px;font-size:13px;white-space:nowrap;background:none;border:1px solid var(--input-border);color:var(--muted-fg)">${icon('arrow-up-down', { size: 13 })}${c('sortCompany')}</button><span class="grow"></span>${count ? c('shown', 'span', 'class="t-foot muted num" style="white-space:nowrap"') : ''}</div>`
}
function deskTable(rows, { w, skeleton = false, panel = false }) {
  const wide = w - (panel ? panelW(w) : 0) >= 1440
  const cols = [
    ['colProject', 'auto'],
    ['colSenior', 168],
    ...(wide ? [['colJuniors', 96]] : []),
    ['colRate', 112],
    ...(wide ? [['colStart', 104]] : []),
    ['colStatus', 150],
  ]
  const head = `<tr>${cols.map(([k]) => `<th scope="col" ${k === 'colRate' || k === 'colJuniors' ? 'style="text-align:right"' : ''}>${c(k)}</th>`).join('')}</tr>`
  const colg = `<colgroup>${cols.map(([, cw]) => `<col${cw === 'auto' ? '' : ` style="width:${cw}px"`}>`).join('')}</colgroup>`
  const sk = (wd) =>
    `<span class="sk" style="width:${wd}px;height:12px;vertical-align:middle"></span>`
  const tr = (p, i) =>
    skeleton
      ? `<tr data-trow aria-hidden="true"><td>${sk([220, 160, 190][i % 3])}</td><td>${sk(110)}</td>${wide ? `<td></td>` : ''}<td>${sk(60)}</td>${wide ? `<td>${sk(60)}</td>` : ''}<td>${sk(70)}</td></tr>`
      : `<tr data-trow><td><a href="#project" class="row" style="gap:10px;align-items:flex-start;color:inherit;text-decoration:none;min-height:24px">${logo(p).replace('class="logo lg"', 'class="logo" style="width:32px;height:32px;font-size:12px;flex:none;border-radius:8px"')}<span class="col" style="min-width:0">${fx(p.co, 'style="font-weight:600;overflow-wrap:anywhere"')}${fx(p.name, 'class="muted t-foot" style="overflow-wrap:anywhere"')}</span></a></td><td>${fx(p.senior)}</td>${wide ? `<td class="r">${fx(String(p.jn.length))}</td>` : ''}<td class="r">${fx(p.rate)}</td>${wide ? `<td class="num muted" style="white-space:nowrap">${fx(p.start)}</td>` : ''}<td><span class="col" style="gap:4px;align-items:flex-start">${p.st ? pill(p.st) : ''}${p.drop ? pill('pillDrop') : ''}</span></td></tr>`
  const bodyRows = skeleton
    ? [0, 1, 2, 3, 4, 5].map((i) => tr(null, i)).join('')
    : rows.map(tr).join('')
  return `<table class="tbl" aria-label="${S.title[0]}" style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0">${colg}<thead>${head}</thead><tbody>${bodyRows}</tbody></table>`
}
const card = (inner) =>
  `<div class="grow" style="min-height:0;overflow:hidden;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)">${inner}</div>`
function deskBody(state, role, w, panel = false) {
  const r = ROLE[role]
  switch (state) {
    case 'loading':
      return `${deskToolbar({ role, count: false })}<div role="status" aria-label="${S.loading[0]}" class="grow col" style="min-height:0">${card(deskTable([], { w, skeleton: true }))}</div>`
    case 'empty':
      return `${deskToolbar({ role, count: false })}${card(stateBlock({ ic: 'briefcase', title: 'emptyTitle', text: r.add ? 'emptyText' : 'emptyReadText' }))}`
    case 'filtered':
      return `${deskToolbar({ role, q: 'оптика', count: false })}${card(stateBlock({ ic: 'search-x', title: 'noMatchTitle', text: 'noMatchText', action: resetBtn }))}`
    case 'error':
      return `${deskToolbar({ role, count: false })}${card(stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: retryBtn, alert: true }))}`
    case 'offline':
      return `${offlineBanner.replace('margin:0 12px 8px', 'margin:0')}${deskToolbar({ role })}${card(deskTable(r.rows, { w }))}`
    case 'pending':
      return `${deskToolbar({ role, tab: 'tabPending', count: false })}${card(deskTable(PENDING, { w }))}`
    case 'archive':
      return `${deskToolbar({ role, tab: 'tabArchive', count: false })}${card(deskTable(ARCHIVE, { w }))}`
    case 'teamless':
      return card(
        stateBlock({ ic: 'users', title: 'teamlessTitle', text: 'teamlessText', action: teamBtn }),
      )
    default:
      return `${deskToolbar({ role })}${card(deskTable(r.rows, { w, panel }))}`
  }
}
function desktopFrame(
  w,
  h,
  { role = 'ADMIN', state = 'list', overlay = '', panel = '', detail = null },
) {
  const r = ROLE[role]
  const acts = detail
    ? r.edit
      ? `<button type="button" class="btn secondary" style="min-height:36px;font-size:14px;padding:0 14px;border-radius:9px">${icon('pencil', { size: 16 })}${c('edit')}</button>${role === 'ADMIN' ? `<button type="button" class="btn ghost" style="min-height:36px;font-size:14px;padding:0 12px;border-radius:9px">${icon('archive', { size: 16 })}${c('archiveAct')}</button>` : ''}`
      : ''
    : r.add && state !== 'teamless'
      ? `<button type="button" class="btn primary" style="min-height:36px;font-size:14px;padding:0 14px;border-radius:9px">${icon('plus', { size: 16, stroke: 2.4 })}${c('add')}</button>`
      : ''
  const crumb = detail
    ? `<span class="muted">Робота</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><a href="#projects" class="muted" style="color:var(--muted-fg);text-decoration:none;min-height:24px;display:inline-flex;align-items:center">${c('back')}</a><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${PRJ.co}</h1>`
    : `<span class="muted">Робота</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${S.title[0]}</h1>`
  const inner = detail
    ? `<div class="col grow" data-screen style="min-width:0;min-height:0;padding:20px 8px 24px;${w >= 1440 ? 'max-width:1200px' : 'max-width:760px'}">${detailBody(role, detail.tab, w, detail.o)}</div>`
    : `<div class="col grow" data-screen style="min-width:0;min-height:0;padding:20px 24px 24px;gap:14px;${w >= 1440 ? 'max-width:1320px' : ''}">${deskBody(state, role, w, !!panel)}</div>`
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar(role)}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)">
    <div class="grow row" style="gap:8px;font-size:14px">${crumb}</div>
    <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button>${acts}</header>
  <div class="row grow" style="min-height:0;align-items:stretch">${inner}${panel}</div></main>${overlay}</div>`
}

// ---------- Frame matrix ----------
const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]
const wrap = (html, w) => page(`<style>${CSS}</style>${html}`, { width: w })
function frameFor(
  base,
  w,
  h,
  { role = 'ADMIN', state = 'list', ov = '', tab = null, o = {} } = {},
) {
  let html
  const detail = tab ? { tab, o } : null
  if (w < 640) {
    const overlay =
      ov === 'create'
        ? createSheet(w, role)
        : ov === 'rate'
          ? rateSheet(w)
          : ov === 'archive'
            ? archSheet(w)
            : ''
    html = detail
      ? phoneDetail(w, h, { role, tab, overlay, o })
      : phoneFrame(w, h, { role, state, overlay })
  } else if (w < 1024) {
    const overlay =
      ov === 'create'
        ? scrim + createPanel(w, role)
        : ov === 'rate'
          ? rateDialog(true)
          : ov === 'archive'
            ? archDialog(true)
            : ''
    html = tabletFrame(w, h, { role, state, overlay, detail })
  } else {
    const modal = w < 1440
    const side = ov === 'create' ? createPanel(w, role) : ''
    const overlay =
      (side && modal ? scrim + side : '') +
      (ov === 'rate' ? rateDialog(false) : ov === 'archive' ? archDialog(false) : '')
    html = desktopFrame(w, h, { role, state, overlay, panel: side && !modal ? side : '', detail })
  }
  return {
    name: `${base}-${w}`,
    base,
    width: w,
    height: h,
    html: wrap(html, w),
    forbid: FORBID[role],
  }
}
const VARIANTS = [
  ['list', {}],
  ['loading', { state: 'loading' }],
  ['empty', { state: 'empty' }],
  ['filtered-empty', { state: 'filtered' }],
  ['error', { state: 'error' }],
  ['offline', { state: 'offline' }],
  ['pending', { state: 'pending' }],
  ['archive', { state: 'archive' }],
  ['create', { ov: 'create' }],
  ['view-overview', { tab: 'tOverview' }],
  ['view-team', { tab: 'tTeam' }],
  ['view-finance', { tab: 'tFinance' }],
  ['view-rate-confirm', { tab: 'tOverview', ov: 'rate' }],
  ['view-archive-confirm', { tab: 'tOverview', ov: 'archive' }],
  ['senior', { role: 'SENIOR' }],
  ['senior-teamless', { role: 'SENIOR', state: 'teamless' }],
  ['view-senior-proposal', { role: 'SENIOR', tab: 'tOverview', o: { proposal: true } }],
  ['hr', { role: 'HR' }],
  ['view-hr', { role: 'HR', tab: 'tOverview' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
