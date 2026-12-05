// Vacancies (Task 6.1) HTML prototypes on the foundation v2 tokens and helpers: list + vacancy detail.

import { icon, page, phone, safeBottom } from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabScreen, tabBar, topBar, TABBAR_H } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

// ---------- Strings (key -> [uk, en]); every visible screen string comes from here ----------
export const strings = {
  title: ['Вакансії', 'Vacancies'],
  add: ['Нова вакансія', 'New vacancy'],
  fAll: ['Усі', 'All'],
  fPublished: ['Опубліковані', 'Published'],
  fDraft: ['Чернетки', 'Drafts'],
  fClosed: ['Закриті', 'Closed'],
  filterLabel: ['Статус вакансії', 'Vacancy status'],
  stPublished: ['Опублікована', 'Published'],
  stDraft: ['Чернетка', 'Draft'],
  stClosed: ['Закрита', 'Closed'],
  colVacancy: ['Вакансія', 'Vacancy'],
  colSalary: ['Зарплата', 'Salary'],
  colApps: ['Відгуки', 'Applications'],
  colPublished: ['Опубліковано', 'Published on'],
  colStatus: ['Статус', 'Status'],
  actions: ['Дії', 'Actions'],
  appsCount: ['Відгуків', 'Applications'],
  emptyTitle: ['Поки немає вакансій', 'No vacancies yet'],
  emptyText: [
    'Створіть першу вакансію. Після публікації вона з’явиться на сайті в розділі «Вакансії».',
    'Create the first vacancy. Once published, it appears on the website under «Vacancies».',
  ],
  emptyAction: ['Створити вакансію', 'Create vacancy'],
  noMatchTitle: ['Немає закритих вакансій', 'No closed vacancies'],
  noMatchText: [
    'Закрита вакансія зникає із сайту, але зберігає відгуки.',
    'A closed vacancy leaves the website but keeps its applications.',
  ],
  showAll: ['Показати всі', 'Show all'],
  errorTitle: ['Не вдалося завантажити вакансії', 'Could not load vacancies'],
  errorText: ['Перевірте з’єднання та спробуйте ще раз.', 'Check the connection and try again.'],
  retry: ['Спробувати ще раз', 'Try again'],
  loading: ['Завантаження вакансій', 'Loading vacancies'],
  back: ['Вакансії', 'Vacancies'],
  detailBar: ['Вакансія', 'Vacancy'],
  tabDetails: ['Деталі', 'Details'],
  tabApps: ['Відгуки', 'Applications'],
  onSite: ['На сайті', 'On the website'],
  edit: ['Редагувати', 'Edit'],
  publish: ['Опублікувати', 'Publish'],
  close: ['Закрити вакансію', 'Close vacancy'],
  restore: ['Відновити', 'Restore'],
  secMain: ['Основне', 'Main'],
  secText: ['Опис', 'Description'],
  secLang: ['Переклади', 'Translations'],
  kDomain: ['Напрям', 'Domain'],
  kLevel: ['Рівень', 'Level'],
  kEmployment: ['Зайнятість', 'Employment'],
  kLocation: ['Локація', 'Location'],
  kSalary: ['Зарплата', 'Salary'],
  kPublished: ['Опубліковано', 'Published on'],
  kCreated: ['Створено', 'Created'],
  kApps: ['Відгуків', 'Applications'],
  readMore: ['Читати повністю', 'Read in full'],
  langEn: ['Англійська', 'English'],
  langUk: ['Українська', 'Ukrainian'],
  trReady: ['Готово', 'Ready'],
  trNone: ['Немає перекладу', 'No translation'],
  dangerDelete: ['Видалити вакансію', 'Delete vacancy'],
  aAll: ['Усі', 'All'],
  aNew: ['Нові', 'New'],
  aViewed: ['Переглянуті', 'Viewed'],
  aRejected: ['Відмова', 'Rejected'],
  appsFilterLabel: ['Статус відгуку', 'Application status'],
  stNew: ['Новий', 'New'],
  stViewed: ['Переглянуто', 'Viewed'],
  stRejected: ['Відмова', 'Rejected'],
  colCandidate: ['Кандидат', 'Candidate'],
  colReceived: ['Отримано', 'Received'],
  colResume: ['Резюме', 'Résumé'],
  resumeYes: ['PDF', 'PDF'],
  resumeGone: ['Видалено', 'Removed'],
  appsEmptyTitle: ['Поки немає відгуків', 'No applications yet'],
  appsEmptyText: [
    'Відгуки з’являються тут, коли кандидат надсилає форму на сайті.',
    'Applications appear here when a candidate sends the form on the website.',
  ],
  appBar: ['Відгук', 'Application'],
  kEmail: ['Email', 'Email'],
  kTelegram: ['Telegram', 'Telegram'],
  kLinkedin: ['LinkedIn', 'LinkedIn'],
  kGithub: ['GitHub', 'GitHub'],
  kReceived: ['Отримано', 'Received'],
  kStatus: ['Статус', 'Status'],
  cover: ['Супровідний лист', 'Cover letter'],
  resume: ['Резюме', 'Résumé'],
  view: ['Переглянути', 'View'],
  download: ['Скачати', 'Download'],
  resumeExpired: [
    'Файл видалено: минув термін зберігання 180 днів.',
    'File removed: the 180-day retention period has passed.',
  ],
  deleteApp: ['Видалити відгук', 'Delete application'],
  formNew: ['Нова вакансія', 'New vacancy'],
  formEdit: ['Редагування', 'Editing'],
  fTitle: ['Назва', 'Title'],
  fTitlePh: ['Наприклад, Senior Go Engineer', 'For example, Senior Go Engineer'],
  fDomain: ['Напрям', 'Domain'],
  fLevel: ['Рівень', 'Level'],
  fEmployment: ['Зайнятість', 'Employment'],
  fLocation: ['Локація', 'Location'],
  fSalary: ['Зарплата на місяць', 'Salary per month'],
  fSalaryFrom: ['від', 'from'],
  fSalaryTo: ['до', 'to'],
  fText: ['Опис', 'Description'],
  fTextHint: ['Підтримує Markdown', 'Markdown supported'],
  fMore: ['Переклади та SEO', 'Translations and SEO'],
  optional: ['(необов’язково)', '(optional)'],
  lvSenior: ['Senior', 'Senior'],
  lvLead: ['Lead', 'Lead'],
  createDraft: ['Створити чернетку', 'Create draft'],
  save: ['Зберегти', 'Save'],
  cancel: ['Скасувати', 'Cancel'],
  closedToast: ['Вакансію закрито', 'Vacancy closed'],
  closedSub: ['Вона зникла із сайту', 'It is off the website'],
  delTitle: ['Видалити вакансію?', 'Delete vacancy?'],
  delText: [
    'Вакансію буде видалено назавжди. Цю дію не можна скасувати.',
    'The vacancy will be deleted for good. This cannot be undone.',
  ],
  delVacancy: ['Вакансія', 'Vacancy'],
  // publish confirm: there is no PUBLISHED -> DRAFT transition, so publish asks first and has no undo
  pubTitle: ['Опублікувати вакансію?', 'Publish the vacancy?'],
  pubText: [
    'Вона зʼявиться на сайті. Повернути її в чернетку не вийде, її можна лише закрити.',
    'It appears on the website. It cannot go back to a draft; it can only be closed.',
  ],
  pubWas: ['Було', 'Was'],
  pubBecomes: ['Стане', 'Becomes'],
  delStatus: ['Статус', 'Status'],
  delApps: ['Відгуків', 'Applications'],
  delete: ['Видалити', 'Delete'],
  offline: [
    'Немає з’єднання. Показуємо збережений список.',
    'No connection. Showing the saved list.',
  ],
}

const S = strings
// A mapped string: textContent equals the uk value exactly (strings.mjs checks it).
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`

// ---------- Data (invented) ----------
const V = (title, domain, ic, level, emp, loc, salary, apps, fresh, st, pub) => ({
  title,
  domain,
  ic,
  level,
  emp,
  loc,
  salary,
  apps,
  fresh,
  st,
  pub,
})
const ROWS = [
  V(
    'Senior Go Engineer для платформи платежів',
    'FinTech',
    'landmark',
    'Senior',
    'Повна зайнятість',
    'Віддалено, Європа',
    '$5 000–6 500',
    14,
    3,
    'stPublished',
    '02.11.2026',
  ),
  V(
    'Lead React Native Developer',
    'EdTech',
    'graduation-cap',
    'Lead',
    'Повна зайнятість',
    'Київ або віддалено',
    '$6 000–7 500',
    9,
    0,
    'stPublished',
    '28.10.2026',
  ),
  V(
    'Senior Data Engineer, рекомендаційна система для маркетплейсу',
    'E-Commerce',
    'shopping-cart',
    'Senior',
    'Контракт',
    'Віддалено',
    '$4 500–5 800',
    21,
    5,
    'stPublished',
    '15.10.2026',
  ),
  V(
    'Senior ML Engineer, обробка мови',
    'AI',
    'brain',
    'Senior',
    'Повна зайнятість',
    'Віддалено',
    '$6 500–8 000',
    0,
    0,
    'stDraft',
    '',
  ),
  V(
    'Senior Platform Engineer',
    'CyberSec',
    'shield',
    'Senior',
    'Часткова зайнятість',
    'Львів',
    '$3 800–4 600',
    6,
    0,
    'stClosed',
    '01.09.2026',
  ),
]
const COUNTS = { fAll: 8, fPublished: 5, fDraft: 2, fClosed: 1 }
const DETAIL = ROWS[0]
const APPS = [
  {
    name: 'Олена Гребенюк',
    email: 'olena.hrebeniuk@example.com',
    date: '17.11.2026',
    st: 'stNew',
    cv: true,
  },
  {
    name: 'Тарас Вишневський',
    email: 'taras.v@example.com',
    date: '16.11.2026',
    st: 'stNew',
    cv: true,
  },
  {
    name: 'Марія-Анна Коцюбинська-Остапчук',
    email: 'maria.anna@example.com',
    date: '12.11.2026',
    st: 'stViewed',
    cv: true,
  },
  {
    name: 'Ігор Петрук',
    email: 'ihor.petruk@example.com',
    date: '03.11.2026',
    st: 'stRejected',
    cv: true,
  },
  {
    name: 'Денис Литвин',
    email: 'denys.lytvyn@example.com',
    date: '14.05.2026',
    st: 'stViewed',
    cv: false,
  },
]
const APP = APPS[0]
const TONE = {
  stPublished: 'ok',
  stDraft: '',
  stClosed: 'err',
  stNew: 'warn',
  stViewed: '',
  stRejected: 'err',
}

// ---------- CSS: list rows share one grid; one track per column in every row ----------
const VAC_CSS = `
.vac{display:grid;grid-template-columns:40px minmax(0,1fr) var(--c3,52px) 44px;column-gap:12px;row-gap:2px;align-items:start;min-height:64px;padding:10px 4px 10px 16px;position:relative}
.vac::after{content:'';position:absolute;left:68px;right:0;bottom:0;height:1px;background:var(--separator)}
.vac>.th{grid-column:1;grid-row:1 / span 2;width:40px;height:40px;border-radius:10px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:var(--muted-fg)}
.vac.ap{--c3:88px}
.vac>.th.av{border-radius:20px;font-size:14px;font-weight:600;color:var(--fg)}
.vac>.tt{grid-column:2;grid-row:1;font-size:16px;line-height:22px;font-weight:500;overflow-wrap:anywhere;min-width:0}
.vac>.dt{grid-column:3;grid-row:1;display:flex;align-items:center;gap:4px;font-size:14px;line-height:22px;color:var(--muted-fg);white-space:nowrap;font-variant-numeric:tabular-nums;justify-content:flex-end}
.vac>.l2{grid-column:2 / 4;grid-row:2;display:flex;gap:12px;align-items:flex-start;min-width:0;font-size:13px;line-height:18px;color:var(--muted-fg)}
.vac .meta{flex:1;display:flex;flex-wrap:wrap;column-gap:12px;min-width:0}
.vac .meta>*{overflow-wrap:anywhere}
.vac .st{flex:none;margin-left:auto;min-height:18px;height:18px;line-height:16px;padding:0 6px;font-size:11px;border-radius:6px}
.vac>a.tt::before{content:'';position:absolute;inset:0}
.vac>.act{position:relative;z-index:1;grid-column:4;grid-row:1 / span 2;align-self:center}
.narrow .vac{padding-left:12px;column-gap:10px;grid-template-columns:36px minmax(0,1fr) var(--c3,52px) 44px}
.narrow .vac>.th{width:36px;height:36px}
.narrow .vac::after{left:58px}
.sk{display:inline-block}
.fscroll{display:flex;gap:8px;padding:4px 16px 10px;overflow-x:auto;scrollbar-width:none}
.chip{display:inline-flex;align-items:center;gap:6px;height:44px;padding:0 14px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;flex:none;background:var(--surface);color:var(--fg);border:1px solid var(--border)}
.chip.on{background:var(--yellow-subtle);border-color:oklch(0.32 0.06 85)}
.chip .n{color:var(--muted-fg);font-variant-numeric:tabular-nums}
.vtabs{display:flex;gap:4px;padding:3px;border-radius:12px;background:var(--surface);border:1px solid var(--border)}
.vtabs>[role=tab]{flex:1;height:44px;display:flex;align-items:center;justify-content:center;gap:6px;border-radius:9px;font-size:15px;font-weight:500;color:var(--muted-fg);white-space:nowrap}
.vtabs>[aria-selected=true]{background:var(--raised);color:var(--fg)}
.vtabs.d>[role=tab]{height:32px;font-size:14px;flex:none;padding:0 14px}
.sec{padding:16px 20px 4px}
dl[data-keytrack]{margin:0}
dl[data-keytrack]>.kv{display:grid;grid-template-columns:120px minmax(0,1fr);column-gap:16px;padding:10px 0;font-size:15px;line-height:20px;border-bottom:1px solid var(--separator)}
dl[data-keytrack]>.kv>dt{color:var(--muted-fg)}
dl[data-keytrack]>.kv>dd{margin:0;overflow-wrap:anywhere}
.clamp{max-height:110px;overflow:hidden;-webkit-mask-image:linear-gradient(to bottom,#000 55%,transparent);mask-image:linear-gradient(to bottom,#000 55%,transparent);font-size:15px;line-height:22px}
.panelhead{display:flex;align-items:center;gap:8px;height:56px;padding:0 8px 0 20px;border-bottom:1px solid var(--border);flex:none}
.tbl th{position:sticky;top:0;background:var(--card);font-size:12px;font-weight:600;color:var(--muted-fg);height:36px;padding:0 12px;border-bottom:1px solid var(--border);white-space:nowrap;text-align:left}
.tbl td{height:40px;padding:8px 12px;border-bottom:1px solid var(--separator);overflow-wrap:anywhere;vertical-align:top;font-size:14px;line-height:22px}
.tbl tr[aria-selected=true] td{background:var(--raised)}
.tbl tr[aria-selected=true] td:first-child{box-shadow:inset 2px 0 0 var(--primary)}
.tbl .st{min-height:20px;height:20px;line-height:18px;padding:0 6px;font-size:12px;border-radius:6px;white-space:nowrap}
.tbl .sub{font-size:13px;line-height:18px;color:var(--muted-fg)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.fld{display:flex;flex-direction:column;gap:6px;padding:0 20px}
.fld>label{font-size:13px;font-weight:500;color:var(--muted-fg)}
.fld .slot{min-height:18px;font-size:13px;line-height:18px;color:var(--muted-fg)}
.ta{height:112px;align-items:flex-start;padding-top:12px}
`

const pill = (st, cls = 'st') => `<span class="pill ${TONE[st]} ${cls}">${c(st)}</span>`
const initials = (n) =>
  n
    .split(/[ -]/)
    .slice(0, 2)
    .map((p) => p[0])
    .join('')

// ---------- Rows (phone / tablet) ----------
function vacRow(x) {
  const apps = `<span class="dt" aria-label="${S.appsCount[0]}: ${x.apps}">${icon('users', { size: 14 })}${fx(x.apps, 'class="num"')}</span>`
  return `<div class="vac" data-trow><span class="th" aria-hidden="true">${icon(x.ic, { size: 18 })}</span><a class="tt" data-hit="44" href="#detail" style="color:inherit;text-decoration:none">${fx(x.title)}</a>${apps}<span class="l2"><span class="meta">${fx(x.level)}${fx(x.loc)}${fx(x.salary, 'class="num"')}</span>${pill(x.st)}</span><button type="button" class="iconbtn act" aria-haspopup="menu" aria-label="${S.actions[0]}: ${x.title}">${icon('ellipsis', { size: 20 })}</button></div>`
}
const skRow = (i) =>
  `<div class="vac" data-trow aria-hidden="true"><span class="th sk" style="border:0"></span><span class="tt"><span class="sk" style="width:${[190, 140, 170][i % 3]}px;height:14px"></span></span><span class="dt"><span class="sk" style="width:28px;height:12px"></span></span><span class="l2"><span class="meta"><span class="sk" style="width:150px;height:10px"></span></span></span><span class="act" style="width:44px;height:44px"></span></div>`
function appRow(x, sel = false) {
  return `<div class="vac ap" data-trow ${sel ? 'aria-current="true" style="background:var(--raised);box-shadow:inset 2px 0 0 var(--primary)"' : ''}><span class="th av" aria-hidden="true">${fx(initials(x.name))}</span><a class="tt" data-hit="44" href="#app" style="color:inherit;text-decoration:none;grid-column:2 / 4">${fx(x.name)}</a><span class="l2"><span class="meta">${fx(x.date, 'class="num"')}</span>${pill(x.st)}</span><button type="button" class="iconbtn act" aria-haspopup="menu" aria-label="${S.actions[0]}: ${x.name}">${icon('ellipsis', { size: 20 })}</button></div>`
}

// Status chips (phone / tablet): one scrollable row of fixed chips; the count never changes a chip's place.
function filterChips(
  on = 'fAll',
  keys = ['fAll', 'fPublished', 'fDraft', 'fClosed'],
  counts = COUNTS,
  label = 'filterLabel',
) {
  return `<div class="fscroll" role="radiogroup" aria-label="${S[label][0]}">${keys
    .map(
      (k) =>
        `<span class="chip${k === on ? ' on' : ''}" role="radio" aria-checked="${k === on}">${c(k)}${fx(counts[k], 'class="n"')}</span>`,
    )
    .join('')}</div>`
}

const stateBlock = ({ ic, tone = 'var(--muted-fg)', title, text, action = '', alert = false }) =>
  `<div ${alert ? 'role="alert"' : ''} class="col" style="align-items:center;text-align:center;gap:6px;padding:48px 32px 24px">
  <span style="width:52px;height:52px;border-radius:16px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 24 })}</span>
  ${c(title, 'div', 'class="t-head" style="margin-top:10px"')}${text ? c(text, 'div', 'class="t-foot muted" style="max-width:320px"') : ''}${action ? `<div style="margin-top:14px">${action}</div>` : ''}</div>`
const btn = (k, cls = 'secondary', ic = '', h = 44, extra = '') =>
  `<button type="button" class="btn ${cls}" style="min-height:${h}px;${extra}">${ic ? icon(ic, { size: 18 }) : ''}${c(k)}</button>`
const offlineBanner = `<div role="status" class="row" style="gap:8px;margin:0 12px 8px;padding:8px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px;align-items:flex-start"><span style="color:var(--warning);flex:none">${icon('wifi-off', { size: 16 })}</span>${c('offline')}</div>`

// ---------- List body (phone / tablet) ----------
const COUNTS0 = { fAll: 0, fPublished: 0, fDraft: 0, fClosed: 0 }
function listBody(state) {
  switch (state) {
    case 'loading':
      return `${filterChips()}<div role="status" aria-label="${S.loading[0]}">${[0, 1, 2, 3, 4].map(skRow).join('')}</div>`
    case 'empty':
      return `${filterChips('fAll', undefined, COUNTS0)}${stateBlock({ ic: 'briefcase', title: 'emptyTitle', text: 'emptyText', action: btn('emptyAction', 'secondary', 'plus') })}`
    case 'filtered':
      return `${filterChips('fClosed', undefined, { ...COUNTS, fClosed: 0 })}${stateBlock({ ic: 'archive', title: 'noMatchTitle', text: 'noMatchText', action: btn('showAll') })}`
    case 'error':
      return `${filterChips()}${stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: btn('retry', 'secondary', 'rotate-cw'), alert: true })}`
    case 'offline':
      return `${offlineBanner}${filterChips()}<div data-list>${ROWS.map(vacRow).join('')}</div>`
    default:
      return `${filterChips()}<div data-list>${ROWS.map(vacRow).join('')}</div>`
  }
}

// ---------- Detail body (every class; one column, max 760 on desktop) ----------
const kv = (k, v) => `<div class="kv">${c(k, 'dt')}<dd>${v}</dd></div>`
const secHead = (k) => c(k, 'h2', 'class="t-over" style="margin:0 0 4px;font-size:12px"')
function detailHead(touch, desk = false) {
  const h = touch ? 44 : 36
  return `<div style="padding:${desk ? '0' : '4px 20px 12px'}">
  <h1 class="t-title" style="margin:0;overflow-wrap:anywhere">${fx(DETAIL.title)}</h1>
  <div class="row" style="gap:12px;margin-top:6px;flex-wrap:wrap;font-size:14px;line-height:20px;color:var(--muted-fg)">${pill(DETAIL.st, '')}${fx(DETAIL.domain)}${fx(DETAIL.salary, 'class="num"')}</div>
  <div class="row" style="gap:8px;margin-top:12px">${btn('edit', 'secondary', 'pencil', h, touch ? 'flex:1' : '')}${touch ? `<a href="#site" class="iconbtn" aria-label="${S.onSite[0]}" style="width:${h}px;height:${h}px;border:1px solid var(--input-border);border-radius:12px;color:var(--fg)">${icon('external-link', { size: 18 })}</a>` : btn('onSite', 'secondary', 'external-link', h)}<button type="button" class="iconbtn" aria-haspopup="menu" aria-label="${S.actions[0]}" style="width:${h}px;height:${h}px;border:1px solid var(--input-border);border-radius:12px">${icon('ellipsis', { size: 18 })}</button></div></div>`
}
function detailTabs(on, touch) {
  return `<div class="vtabs${touch ? '' : ' d'}" role="tablist" style="${touch ? 'margin:0 20px' : 'width:fit-content'}"><span role="tab" aria-selected="${on === 'details'}">${c('tabDetails')}</span><span role="tab" aria-selected="${on === 'apps'}">${c('tabApps')}${fx(DETAIL.apps, 'class="num muted"')}</span></div>`
}
function detailsPanel(touch) {
  return `<div class="sec">${secHead('secMain')}<dl data-keytrack>${kv('kDomain', fx(DETAIL.domain))}${kv('kLevel', fx(DETAIL.level))}${kv('kEmployment', fx(DETAIL.emp))}${kv('kLocation', fx(DETAIL.loc))}${kv('kSalary', fx(DETAIL.salary, 'class="num"'))}${kv('kPublished', fx(DETAIL.pub, 'class="num"'))}${kv('kApps', fx(DETAIL.apps, 'class="num"'))}</dl></div>
  <div class="sec">${secHead('secText')}<p class="clamp" style="margin:4px 0 0">${fx('Шукаємо інженера, який візьме на себе сервіс розрахунків між мерчантами та банками-партнерами. Ви працюватимете з Go, PostgreSQL і Kafka, проєктуватимете ідемпотентні API та розбиратимете інциденти разом із командою підтримки. Важливо: досвід з високонавантаженими системами від трьох років, розуміння транзакційної моделі та бажання писати тести до коду. Команда з шести людей, релізи щотижня, без нічних чергувань.')}</p><button type="button" class="btn ghost" style="padding:0;min-height:44px;color:var(--primary)">${c('readMore')}</button></div>
  <div class="sec">${secHead('secLang')}<dl data-keytrack>${kv('langEn', pill('stPublished', '').replace(c('stPublished'), c('trReady')))}${kv('langUk', `<span class="muted">${c('trNone')}</span>`)}</dl></div>
  <div class="sec" style="padding-bottom:24px">${btn('dangerDelete', 'ghost', 'trash-2', touch ? 44 : 36, 'color:var(--destructive);padding:0 8px;margin-left:-8px')}</div>`
}
function appsPanel(state, sel = -1) {
  const counts = { aAll: 14, aNew: 3, aViewed: 8, aRejected: 3 }
  const chips = filterChips(
    'aAll',
    ['aAll', 'aNew', 'aViewed', 'aRejected'],
    state === 'apps-empty' ? { aAll: 0, aNew: 0, aViewed: 0, aRejected: 0 } : counts,
    'appsFilterLabel',
  )
  if (state === 'apps-empty')
    return `<div style="padding-top:12px">${chips}${stateBlock({ ic: 'inbox', title: 'appsEmptyTitle', text: 'appsEmptyText', action: btn('onSite', 'secondary', 'external-link') })}</div>`
  return `<div style="padding-top:12px">${chips}<div data-list>${APPS.map((x, i) => appRow(x, i === sel)).join('')}</div></div>`
}
function detailBody(tab, touch) {
  return `${detailHead(touch)}${detailTabs(tab === 'details' ? 'details' : 'apps', touch)}${tab === 'details' ? detailsPanel(touch) : appsPanel(tab)}`
}

// ---------- Overlays: application, form, toast, confirm ----------
function appBody(touch) {
  const h = touch ? 44 : 36
  return `<div style="padding:4px 20px 0">${fx(APP.name, 'role="heading" aria-level="2" class="t-head" style="display:block;overflow-wrap:anywhere"')}</div>
  <div style="padding:12px 20px 4px"><div class="vtabs${touch ? '' : ' d'}" role="radiogroup" aria-label="${S.kStatus[0]}">${['stNew', 'stViewed', 'stRejected'].map((k) => `<span role="radio" aria-checked="${k === APP.st}" class="grow" style="height:${h}px;display:flex;align-items:center;justify-content:center;border-radius:9px;font-size:15px;font-weight:500;${k === APP.st ? 'background:var(--raised);color:var(--fg)' : 'color:var(--muted-fg)'}">${c(k)}</span>`).join('')}</div></div>
  <div class="sec" style="padding-top:8px"><dl data-keytrack>${kv('kEmail', fx(APP.email))}${kv('kTelegram', fx('@olena_hr'))}${kv('kLinkedin', fx('linkedin.com/in/olena-hrebeniuk'))}${kv('kGithub', fx('github.com/ohrebeniuk'))}${kv('kReceived', fx(APP.date, 'class="num"'))}</dl></div>
  <div class="sec">${secHead('cover')}<p class="clamp" style="margin:4px 0 0;max-height:66px">${fx('Добрий день! Шість років пишу на Go, останні три в процесингу платежів. Мені близька ваша вимога щодо тестів: у поточній команді я впровадила контрактні тести між сервісами.')}</p><button type="button" class="btn ghost" style="padding:0;min-height:${h}px;color:var(--primary)">${c('readMore')}</button></div>
  <div class="sec">${secHead('resume')}<div class="row" style="gap:8px;margin-top:6px">${btn('view', 'secondary', 'eye', h, 'flex:1;padding:0 8px')}${btn('download', 'secondary', 'download', h, 'flex:1;padding:0 8px')}</div></div>`
}
const appFoot = (touch) =>
  `<div style="padding:8px 20px 12px;border-top:1px solid var(--border);flex:none">${btn('deleteApp', 'ghost', 'trash-2', touch ? 44 : 36, 'color:var(--destructive);width:100%')}</div>`

const fld = (k, inner, { opt = false, hint = '' } = {}) =>
  `<div class="fld"><label>${c(k)}${opt ? ` ${c('optional', 'span', 'style="font-weight:400"')}` : ''}</label>${inner}<div class="slot">${hint ? c(hint) : ''}</div></div>`
const input = (v, ph = false, cls = '') =>
  `<div class="input ${cls}" role="textbox" style="font-size:16px">${ph ? c(v, 'span', 'class="muted"') : fx(v, 'style="overflow-wrap:anywhere"')}</div>`
const picker = (v) =>
  `<button type="button" class="input" aria-haspopup="listbox"><span class="grow" style="text-align:left">${fx(v)}</span>${icon('chevron-down', { size: 18 })}</button>`
function formBody(edit) {
  const lv = `<div class="vtabs" role="radiogroup" aria-label="${S.fLevel[0]}">${['lvSenior', 'lvLead'].map((k, i) => `<span role="radio" aria-checked="${i === 0}" class="grow" style="height:40px;display:flex;align-items:center;justify-content:center;border-radius:9px;font-size:15px;font-weight:500;${i === 0 ? 'background:var(--raised);color:var(--fg)' : 'color:var(--muted-fg)'}">${c(k)}</span>`).join('')}</div>`
  return `<div class="col" style="gap:2px;padding-top:8px">${fld('fTitle', edit ? input(DETAIL.title) : input('fTitlePh', true))}${fld('fDomain', picker(edit ? DETAIL.domain : 'FinTech'))}${fld('fLevel', lv)}${fld('fEmployment', picker('Повна зайнятість'))}${fld('fLocation', edit ? input(DETAIL.loc) : input('Віддалено'))}
  ${fld('fSalary', `<div class="row" style="gap:8px"><div style="flex:1;min-width:0">${input(edit ? '5 000' : 'fSalaryFrom', !edit, 'num')}</div><div style="flex:1;min-width:0">${input(edit ? '6 500' : 'fSalaryTo', !edit, 'num')}</div><span class="pill" data-foundation style="flex:none;height:48px;padding:0 12px;border-radius:12px">USD</span></div>`, { opt: true })}
  ${fld('fText', input(edit ? 'Шукаємо інженера, який візьме на себе сервіс розрахунків' : '', false, 'ta'), { hint: 'fTextHint' })}
  <div style="padding:0 20px 8px"><button type="button" class="row" style="width:100%;min-height:44px;gap:8px;background:none;border:0;border-top:1px solid var(--separator);color:var(--fg);font:inherit;font-size:15px;padding:0">${icon('languages', { size: 18 })}${c('fMore', 'span', 'class="grow" style="text-align:left"')}${icon('chevron-right', { size: 18 })}</button></div></div>`
}

const scrim = '<div class="scrim" style="z-index:70"></div>'
const panelW = (w) => (w < 1024 ? 400 : w < 1440 ? 420 : 480)
function sheet(w, { label, bar, lead = 'cancel', inner, foot = '', top = 54 }) {
  return `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${label}" style="top:${w <= 320 ? 20 : top}px;display:flex;flex-direction:column">
  <div class="grabber" aria-hidden="true"></div>
  <div class="sheethead" style="--side:100px"><div class="a"><button type="button" class="btn ghost" style="padding:0 8px;font-weight:400">${c(lead)}</button></div>${c(bar, 'div', 'class="t"')}<div class="a r"></div></div>
  <div style="flex:1;min-height:0;overflow:hidden">${inner}</div><div style="padding-bottom:${safeBottom(w)}px">${foot}</div></div>`
}
function panel(w, { label, head, inner, foot = '', modal }) {
  const touch = w < 1024
  return `<aside data-ov role="dialog" ${modal ? 'aria-modal="true"' : ''} aria-label="${label}" class="col" style="${modal ? 'position:absolute;right:0;top:0;bottom:0;z-index:75;box-shadow:-20px 0 60px oklch(0 0 0 / 0.5);' : 'flex:none;'}width:${panelW(w)}px;background:var(--popover);border-left:1px solid var(--border)">
  <div class="panelhead" data-panehead>${head}<button type="button" class="iconbtn" aria-label="${S.cancel[0]}" style="width:${touch ? 44 : 36}px;height:${touch ? 44 : 36}px">${icon('x', { size: 18 })}</button></div>
  <div style="flex:1;min-height:0;overflow:hidden;padding-top:8px">${inner}</div>${foot}</aside>`
}
const formFoot = (edit, touch, phone = false) =>
  phone
    ? `<div style="padding:8px 20px 8px">${btn(edit ? 'save' : 'createDraft', 'primary', '', 48, 'width:100%')}</div>`
    : `<div class="row" style="gap:8px;padding:12px 20px;border-top:1px solid var(--border);justify-content:flex-end">${btn('cancel', 'secondary', '', touch ? 44 : 36)}${btn(edit ? 'save' : 'createDraft', 'primary', '', touch ? 44 : 36)}</div>`

const floatBox = (pos, inner, h = 52) =>
  `<div data-ov data-float class="row" style="position:absolute;z-index:80;gap:10px;min-height:${h}px;padding:4px 4px 4px 12px;border-radius:14px;background:oklch(0.2 0.006 85);border:1px solid oklch(0.28 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);font-size:14px;line-height:18px;${pos}">${inner}</div>`
const undoToast = (pos, b = 44) =>
  floatBox(
    pos,
    `<span style="color:var(--positive);flex:none">${icon('circle-check', { size: 18 })}</span><span class="grow col" style="min-width:0" role="status">${c('closedToast')}${c('closedSub', 'span', 'class="t-foot muted"')}</span><button type="button" class="btn ghost" style="color:var(--primary);min-height:${b}px;padding:0 10px">${c('cancel')}</button><i style="position:absolute;left:0;bottom:0;height:2px;width:62%;background:var(--primary);opacity:0.7"></i>`,
  )
const pubBody = () =>
  `${c('pubTitle', 'div', 'class="t-head" style="padding:0 20px"')}${c('pubText', 'div', 'class="t-foot muted" style="padding:4px 20px 0"')}<dl data-keytrack style="padding:8px 20px">${kv('delVacancy', fx(DETAIL.title))}${kv('pubWas', pill('stDraft', ''))}${kv('pubBecomes', pill('stPublished', ''))}</dl>`
const pubSheet = (w) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S.pubTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${pubBody()}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary">${c('publish')}</button><button type="button" class="btn secondary">${c('cancel')}</button></div></div>`
const pubDialog = (touch) =>
  `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${S.pubTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${pubBody()}<div class="row" style="gap:8px;padding:8px 20px 0;justify-content:flex-end">${btn('cancel', 'secondary', '', touch ? 44 : 36)}${btn('publish', 'primary', '', touch ? 44 : 36)}</div></div>`
const confirmBody = () =>
  `${c('delTitle', 'div', 'class="t-head" style="padding:0 20px"')}${c('delText', 'div', 'class="t-foot muted" style="padding:4px 20px 0"')}<dl data-keytrack style="padding:8px 20px">${kv('delVacancy', fx(DETAIL.title))}${kv('delStatus', pill(DETAIL.st, ''))}${kv('delApps', fx(DETAIL.apps, 'class="num"'))}</dl>`
const confirmSheet = (w) =>
  `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S.delTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${confirmBody()}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn secondary" style="color:var(--destructive)">${c('delete')}</button><button type="button" class="btn secondary" style="font-weight:700">${c('cancel')}</button></div></div>`
const confirmDialog = (touch) =>
  `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${S.delTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${confirmBody()}<div class="row" style="gap:8px;padding:8px 20px 0;justify-content:flex-end">${btn('cancel', 'secondary', '', touch ? 44 : 36)}${btn('delete', 'secondary', '', touch ? 44 : 36, 'color:var(--destructive)')}</div></div>`

// ---------- Phone (< 640) ----------
const addFab = (w) =>
  `<button type="button" class="fab" aria-label="${S.add[0]}" style="bottom:${TABBAR_H + safeBottom(w) + 16}px">${icon('plus', { size: 26, stroke: 2.4 })}</button>`
function phoneList(w, h, role, state, overlay) {
  const html = tabScreen({
    w,
    h,
    role,
    active: '/vacancies',
    title: S.title[0],
    body: `<div data-screen>${listBody(state)}</div>`,
    overlay: overlay + addFab(w),
    showFab: false,
    search: false,
  })
  return html.replace(
    /<div class="t-large">([^<]*)<\/div>/,
    '<h1 class="t-large" style="margin:0">$1</h1>',
  )
}
// A pushed screen: back + centred «Вакансія» in the bar; the tab bar stays (shell-v2 push).
function phoneDetail(w, h, role, tab, overlay) {
  const inner = `${topBar({ back: true, title: S.detailBar[0], search: false })}<div class="content"><div data-screen>${detailBody(tab, true)}</div><div style="height:${TABBAR_H + safeBottom(w) + 24}px"></div></div>${tabBar(role, '/vacancies', { w })}`
  return phone({ w, h, inner, overlay })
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
  <div aria-label="${S.add[0]}" role="button" style="width:52px;height:52px;border-radius:16px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;margin-bottom:10px">${icon('plus', { size: 24, stroke: 2.4 })}</div>
  ${shown.map((d) => item(d, d === '/vacancies', DEST[d].label, DEST[d].icon)).join('')}${item('more', false, 'Ще', 'ellipsis')}
  <div style="flex:1"></div></nav>`
}
function tabletFrame(w, h, { role, view, state, overlay }) {
  const detail = view !== 'list'
  const head = detail
    ? `<div class="row" style="height:56px;padding:0 8px 0 4px;flex:none"><button type="button" class="iconbtn" aria-label="${S.back[0]}">${icon('chevron-left', { size: 26, stroke: 2 })}</button>${c('back', 'span', 'class="grow" style="font-size:15px;color:var(--muted-fg)"')}<span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>`
    : `<div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><h1 class="grow t-title" style="margin:0">${S.title[0]}</h1><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>`
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(role, h)}
  <section aria-label="${S.title[0]}" class="col grow" style="min-width:0">${head}
  <div data-screen style="flex:1;min-height:0;overflow:hidden;max-width:640px">${detail ? detailBody(view, true) : listBody(state)}</div></section>${overlay}</div>
  <div class="homebar" style="width:180px"></div></div>`
}

// ---------- Desktop (>= 1024): sidebar + header + table / detail ----------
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
            const on = d === '/vacancies'
            return `<div class="row" ${on ? 'aria-current="page"' : ''} style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:${on ? 600 : 500};${on ? 'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary)' : 'color:var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(DEST[d].icon, { size: 17 })}</span><span class="grow">${DEST[d].label}</span></div>`
          })
          .join('')}`,
    )
    .join('')}<div style="flex:1"></div></nav>`
}
function deskFilter(
  on = 'fAll',
  keys = ['fAll', 'fPublished', 'fDraft', 'fClosed'],
  counts = COUNTS,
  label = 'filterLabel',
) {
  return `<div class="vtabs d" role="radiogroup" aria-label="${S[label][0]}" style="width:fit-content">${keys.map((k) => `<span role="radio" aria-checked="${k === on}" style="height:32px;display:flex;align-items:center;gap:6px;padding:0 12px;border-radius:9px;font-size:14px;font-weight:500;white-space:nowrap;${k === on ? 'background:var(--raised);color:var(--fg)' : 'color:var(--muted-fg)'}">${c(k)}${fx(counts[k], 'class="num muted"')}</span>`).join('')}</div>`
}
const card = (inner) =>
  `<div class="grow" style="min-height:0;overflow:hidden;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)">${inner}</div>`
function vacTable(w, skeleton = false) {
  const wide = w >= 1440
  const cols = [
    ['colVacancy', 'auto'],
    ['colSalary', 150],
    ['colApps', 96],
    ...(wide ? [['colPublished', 116]] : []),
    ['colStatus', 132],
  ]
  const head = `<tr>${cols.map(([k]) => `<th scope="col">${c(k)}</th>`).join('')}<th scope="col" style="width:48px">${c('actions', 'span', 'class="sr"')}</th></tr>`
  const colg = `<colgroup>${cols.map(([, cw]) => `<col${cw === 'auto' ? '' : ` style="width:${cw}px"`}>`).join('')}<col style="width:48px"></colgroup>`
  const sk = (wd) =>
    `<span class="sk" style="width:${wd}px;height:12px;vertical-align:middle"></span>`
  const tr = (x, i) =>
    skeleton
      ? `<tr data-trow aria-hidden="true"><td>${sk([260, 200, 230][i % 3])}<div style="margin-top:6px">${sk(150)}</div></td><td>${sk(90)}</td><td>${sk(24)}</td>${wide ? `<td>${sk(70)}</td>` : ''}<td>${sk(80)}</td><td></td></tr>`
      : `<tr data-trow><td><div class="row" style="gap:10px;align-items:flex-start"><span aria-hidden="true" style="flex:none;color:var(--muted-fg);display:grid;height:22px;place-items:center">${icon(x.ic, { size: 16 })}</span><div style="min-width:0"><a href="#detail" style="color:inherit;text-decoration:none;display:block;min-height:24px;font-weight:500">${fx(x.title)}</a><div class="sub">${fx(`${x.level}, ${x.emp}, ${x.loc}`)}</div></div></div></td><td class="num" style="white-space:nowrap">${fx(x.salary)}</td><td class="num">${fx(x.apps)}${x.fresh ? ` ${fx(`+${x.fresh}`, 'style="color:var(--primary)"')}` : ''}</td>${wide ? `<td class="muted num" style="white-space:nowrap">${x.pub ? fx(x.pub) : ''}</td>` : ''}<td>${pill(x.st)}</td><td style="padding:2px 6px;text-align:center"><button type="button" class="iconbtn" aria-haspopup="menu" aria-label="${S.actions[0]}: ${x.title}" style="width:36px;height:36px">${icon('ellipsis', { size: 16 })}</button></td></tr>`
  const rows = skeleton ? [0, 1, 2, 3, 4].map((i) => tr(null, i)) : ROWS.map(tr)
  return `<table class="tbl" aria-label="${S.title[0]}" style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0">${colg}<thead>${head}</thead><tbody>${rows.join('')}</tbody></table>`
}
function appsTable(sel = -1) {
  const cols = [
    ['colCandidate', 'auto'],
    ['colReceived', 112],
    ['colResume', 104],
    ['colStatus', 132],
  ]
  const head = `<tr>${cols.map(([k]) => `<th scope="col">${c(k)}</th>`).join('')}<th scope="col" style="width:48px">${c('actions', 'span', 'class="sr"')}</th></tr>`
  const colg = `<colgroup>${cols.map(([, cw]) => `<col${cw === 'auto' ? '' : ` style="width:${cw}px"`}>`).join('')}<col style="width:48px"></colgroup>`
  const tr = (x, i) =>
    `<tr data-trow ${i === sel ? 'aria-selected="true"' : ''}><td><a href="#app" style="color:inherit;text-decoration:none;display:block;min-height:24px;font-weight:500">${fx(x.name)}</a><div class="sub">${fx(x.email)}</div></td><td class="muted num" style="white-space:nowrap">${fx(x.date)}</td><td class="muted">${x.cv ? c('resumeYes') : c('resumeGone')}</td><td>${pill(x.st)}</td><td style="padding:2px 6px;text-align:center"><button type="button" class="iconbtn" aria-haspopup="menu" aria-label="${S.actions[0]}: ${x.name}" style="width:36px;height:36px">${icon('ellipsis', { size: 16 })}</button></td></tr>`
  return `<table class="tbl" aria-label="${S.tabApps[0]}" style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0">${colg}<thead>${head}</thead><tbody>${APPS.map(tr).join('')}</tbody></table>`
}
function deskList(state, w) {
  switch (state) {
    case 'loading':
      return `${deskFilter()}<div role="status" aria-label="${S.loading[0]}" class="grow col" style="min-height:0">${card(vacTable(w, true))}</div>`
    case 'empty':
      return `${deskFilter('fAll', undefined, COUNTS0)}${card(stateBlock({ ic: 'briefcase', title: 'emptyTitle', text: 'emptyText', action: btn('emptyAction', 'secondary', 'plus', 36) }))}`
    case 'filtered':
      return `${deskFilter('fClosed', undefined, { ...COUNTS, fClosed: 0 })}${card(stateBlock({ ic: 'archive', title: 'noMatchTitle', text: 'noMatchText', action: btn('showAll', 'secondary', '', 36) }))}`
    case 'error':
      return `${deskFilter()}${card(stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: btn('retry', 'secondary', 'rotate-cw', 36), alert: true }))}`
    case 'offline':
      return `${offlineBanner.replace('margin:0 12px 8px', 'margin:0')}${deskFilter()}${card(vacTable(w))}`
    default:
      return `${deskFilter()}${card(vacTable(w))}`
  }
}
function deskDetail(view, sel) {
  const apps = view !== 'details'
  const body = apps
    ? view === 'apps-empty'
      ? card(
          stateBlock({
            ic: 'inbox',
            title: 'appsEmptyTitle',
            text: 'appsEmptyText',
            action: btn('onSite', 'secondary', 'external-link', 36),
          }),
        )
      : `${deskFilter('aAll', ['aAll', 'aNew', 'aViewed', 'aRejected'], { aAll: 14, aNew: 3, aViewed: 8, aRejected: 3 }, 'appsFilterLabel')}${card(appsTable(sel))}`
    : `<div style="max-width:760px;margin:0 -20px">${detailsPanel(false)}</div>`
  return `<div style="max-width:960px">${detailHead(false, true)}</div>${detailTabs(apps ? 'apps' : 'details', false)}${body}`
}
function desktopFrame(w, h, { role, view, state, overlay = '', side = '', sel = -1 }) {
  const detail = view !== 'list'
  const crumbs = detail
    ? `<span class="muted">Найм</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><a href="#list" style="color:var(--muted-fg);text-decoration:none;display:inline-flex;align-items:center;min-height:24px">${c('back')}</a><span class="muted">${icon('chevron-right', { size: 14 })}</span>${c('detailBar', 'span', 'style="font-weight:600"')}`
    : `<span class="muted">Найм</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${S.title[0]}</h1>`
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar(role)}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)">
    <div class="grow row" style="gap:8px;font-size:14px">${crumbs}</div>
    <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button>
    <button type="button" class="btn primary" style="min-height:36px;font-size:14px;padding:0 14px;border-radius:9px">${icon('plus', { size: 16, stroke: 2.4 })}${c('add')}</button></header>
  <div class="row grow" style="min-height:0;align-items:stretch"><div class="col grow" data-screen style="min-width:0;min-height:0;padding:20px 24px 24px;gap:14px;${w >= 1440 ? 'max-width:1320px' : ''}">${detail ? deskDetail(view, sel) : deskList(state, w)}</div>${side}</div></main>${overlay}</div>`
}

// ---------- Frame matrix ----------
const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]
const wrap = (html, w) => page(`<style>${VAC_CSS}</style>${html}`, { width: w })
function overlayFor(ov, w) {
  const touch = w < 1024
  const modal = w < 1440
  const isPhone = w < 640
  if (ov === 'create' || ov === 'edit') {
    const edit = ov === 'edit'
    const label = S[edit ? 'formEdit' : 'formNew'][0]
    if (isPhone)
      return {
        overlay: sheet(w, {
          label,
          bar: edit ? 'formEdit' : 'formNew',
          inner: formBody(edit),
          foot: formFoot(edit, true, true),
        }),
      }
    const p = panel(w, {
      label,
      head: c(edit ? 'formEdit' : 'formNew', 'div', 'class="grow t-head"'),
      inner: formBody(edit),
      foot: formFoot(edit, touch),
      modal,
    })
    return modal || touch ? { overlay: scrim + p } : { side: p }
  }
  if (ov === 'app') {
    if (isPhone)
      return {
        overlay: sheet(w, {
          label: APP.name,
          bar: 'appBar',
          lead: 'cancel',
          inner: appBody(true),
          foot: appFoot(true),
        }),
        sel: 0,
      }
    const p = panel(w, {
      label: APP.name,
      head: c('appBar', 'div', 'class="grow t-head"'),
      inner: appBody(touch),
      foot: appFoot(touch),
      modal,
    })
    return modal || touch ? { overlay: scrim + p, sel: 0 } : { side: p, sel: 0 }
  }
  if (ov === 'undo') {
    const pos = isPhone
      ? `left:12px;right:12px;bottom:${TABBAR_H + safeBottom(w) + 16}px`
      : `right:24px;bottom:24px;width:${touch ? 360 : 380}px`
    return { overlay: undoToast(pos, touch ? 44 : 32) }
  }
  if (ov === 'confirm') return { overlay: isPhone ? confirmSheet(w) : confirmDialog(touch) }
  if (ov === 'publish') return { overlay: isPhone ? pubSheet(w) : pubDialog(touch) }
  return {}
}
function frameFor(base, w, h, { role = 'ADMIN', view = 'list', state = 'list', ov = '' } = {}) {
  const o = overlayFor(ov, w)
  let html
  if (w < 640)
    html =
      view === 'list'
        ? phoneList(w, h, role, state, o.overlay ?? '')
        : phoneDetail(w, h, role, view, o.overlay ?? '')
  else if (w < 1024) html = tabletFrame(w, h, { role, view, state, overlay: o.overlay ?? '' })
  else
    html = desktopFrame(w, h, {
      role,
      view,
      state,
      overlay: o.overlay ?? '',
      side: o.side ?? '',
      sel: o.sel ?? -1,
    })
  if (w < 640 && view !== 'list' && o.sel === 0)
    html = html.replace(
      '<div class="vac ap" data-trow >',
      '<div class="vac ap" data-trow aria-current="true" style="background:var(--raised);box-shadow:inset 2px 0 0 var(--primary)">',
    )
  return { name: `${base}-${w}`, base, width: w, height: h, html: wrap(html, w), forbid: [] }
}
const VARIANTS = [
  ['list', {}],
  ['loading', { state: 'loading' }],
  ['empty', { state: 'empty' }],
  ['filtered-empty', { state: 'filtered' }],
  ['error', { state: 'error' }],
  ['offline', { state: 'offline' }],
  ['create', { ov: 'create' }],
  ['hr', { role: 'HR' }],
  ['detail', { view: 'details' }],
  ['edit', { view: 'details', ov: 'edit' }],
  ['close-undo', { view: 'details', ov: 'undo' }],
  ['publish-confirm', { view: 'details', ov: 'publish' }],
  ['delete-confirm', { view: 'details', ov: 'confirm' }],
  ['applications', { view: 'apps' }],
  ['applications-empty', { view: 'apps-empty' }],
  ['application', { view: 'apps', ov: 'app' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) =>
    SIZES.map(([w, h]) => {
      // publish-confirm: the vacancy behind the confirm is still a draft
      const st = DETAIL.st
      if (o.ov === 'publish') DETAIL.st = 'stDraft'
      const f = frameFor(base, w, h, o)
      DETAIL.st = st
      return f
    }),
  )
}
