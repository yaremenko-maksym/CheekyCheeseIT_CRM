// Job queue (Task 6.2) HTML prototypes on the foundation v2 tokens and helpers: the external vacancy queue.

import { icon, page, phone, safeBottom, snackbar } from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabScreen, TABBAR_H } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

// ---------- Strings (key -> [uk, en]); every visible screen string comes from here ----------
export const strings = {
  title: ['Черга вакансій', 'Job queue'],
  tabNew: ['Нові', 'New'],
  tabSubmitted: ['Подані', 'Submitted'],
  tabHidden: ['Приховані', 'Hidden'],
  tabsLabel: ['Розділ черги', 'Queue section'],
  search: ['Назва або компанія', 'Title or company'],
  filters: ['Фільтри', 'Filters'],
  sortNew: ['Спочатку нові', 'Newest first'],
  sortLabel: ['Сортування', 'Sort'],
  colVacancy: ['Вакансія', 'Vacancy'],
  colLevel: ['Рівень', 'Level'],
  colMatch: ['Збіг', 'Match'],
  colSources: ['Джерела', 'Sources'],
  colPublished: ['Опубліковано', 'Published'],
  actions: ['Дії', 'Actions'],
  matchTeam: ['Сеньйорів вашої команди зі збігом', 'Seniors of your team with a match'],
  matchStudio: ['Сеньйорів зі збігом', 'Seniors with a match'],
  triage: ['Потребує розгляду', 'Needs review'],
  triageReason: ['Роботодавця не вдалося підтвердити', 'The employer could not be confirmed'],
  submittedN: ['подано', 'submitted'],
  hiddenBy: ['Приховано', 'Hidden'],
  hide: ['Приховати', 'Hide'],
  restore: ['Повернути', 'Restore'],
  reasonTitle: ['Чому приховати?', 'Why hide it?'],
  reasonTeam: ['Буде приховано для вашої команди', 'It will be hidden for your team'],
  reasonStudio: ['Буде приховано для всієї студії', 'It will be hidden for the whole studio'],
  rNotRelevant: ['Нерелевантна', 'Not relevant'],
  rSpam: ['Спам', 'Spam'],
  rDeadLink: ['Мертве посилання', 'Dead link'],
  cancel: ['Скасувати', 'Cancel'],
  hiddenToast: ['Вакансію приховано', 'Vacancy hidden'],
  emptyTitle: ['Нових вакансій немає', 'No new vacancies'],
  emptyText: [
    'Тут з’являються вакансії з джерел, які мають збіг зі стеком ваших сеньйорів.',
    'Vacancies from the sources that match your seniors’ stack appear here.',
  ],
  noMatchTitle: ['Нічого не знайдено', 'Nothing found'],
  noMatchText: ['Змініть пошук або скиньте фільтри.', 'Change the search or reset the filters.'],
  resetFilters: ['Скинути фільтри', 'Reset filters'],
  errorTitle: ['Не вдалося завантажити чергу', 'Could not load the queue'],
  errorText: ['Спробуйте ще раз.', 'Try again.'],
  retry: ['Спробувати ще раз', 'Try again'],
  noTeamTitle: ['Вам не призначено жодної команди', 'You are not assigned to any team'],
  noTeamText: [
    'Черга з’явиться, коли адміністратор додасть вас до команди.',
    'The queue appears when an administrator adds you to a team.',
  ],
  loading: ['Завантажуємо чергу', 'Loading the queue'],
  updates: ['З’явилися оновлення', 'There are updates'],
  showUpdates: ['Показати', 'Show'],
  loadingMore: ['Завантажуємо ще', 'Loading more'],
  filtersTitle: ['Фільтри', 'Filters'],
  fSource: ['Джерело', 'Source'],
  fMatchType: ['Тип збігу', 'Match type'],
  mAny: ['Будь-який', 'Any'],
  mStack: ['Збіг стеку', 'Stack match'],
  mTriage: ['Потребує розгляду', 'Needs review'],
  fSalary: ['Зарплата, мінімум на місяць', 'Salary, minimum per month'],
  fSalaryPh: ['Будь-яка', 'Any'],
  fSourceStatus: ['Статус на джерелі', 'Status at the source'],
  sOpen: ['Відкрита', 'Open'],
  sAll: ['Усі', 'All'],
  optional: ['(необов’язково)', '(optional)'],
  apply: ['Застосувати', 'Apply'],
  filtersOn: ['Фільтри: 2', 'Filters: 2'],
  cardBar: ['Вакансія', 'Vacancy'],
  close: ['Закрити', 'Close'],
  kCompany: ['Компанія', 'Company'],
  kSource: ['Джерело', 'Source'],
  kSalary: ['Зарплата', 'Salary'],
  kPublished: ['Опубліковано', 'Published'],
  kLevel: ['Рівень', 'Level'],
  kAlso: ['Також на', 'Also on'],
  secStack: ['Збіг стеку', 'Stack match'],
  secSeniors: ['Сеньйори зі збігом', 'Seniors with a match'],
  secText: ['Опис', 'Description'],
  readMore: ['Читати повністю', 'Read in full'],
  submit: ['Записати подачу', 'Record submission'],
  submitted: ['Подано', 'Submitted'],
  stopListed: ['Компанія в стоп-листі', 'Company on the stop list'],
  resume: ['Резюме під вакансію', 'Tailored résumé'],
  openSource: ['Відкрити на джерелі', 'Open at the source'],
  assignTeam: ['Призначити команді', 'Assign to a team'],
  hideAll: ['Приховати для всіх', 'Hide for everyone'],
  hideAllTitle: ['Приховати для всієї студії?', 'Hide for the whole studio?'],
  hideAllText: [
    'Вакансія зникне з черги для всіх команд.',
    'The vacancy leaves the queue for every team.',
  ],
  kVacancy: ['Вакансія', 'Vacancy'],
  kReason: ['Причина', 'Reason'],
  keep: ['Не приховувати', 'Keep it'],
  offline: [
    'Немає з’єднання. Показуємо збережену чергу.',
    'No connection. Showing the saved queue.',
  ],
}

const S = strings
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`

// ---------- Data (invented) ----------
const J = (title, company, src, level, kw, match, also, age, more = {}) => ({
  title,
  company,
  src,
  level,
  kw,
  match,
  also,
  age,
  ...more,
})
const ROWS = [
  J(
    'Senior Backend Engineer (Go, Kafka)',
    'Northwind Pay',
    'DOU',
    'Senior',
    ['Go', 'Kafka', 'PostgreSQL', 'gRPC', 'Kubernetes'],
    3,
    2,
    '2 год тому',
  ),
  J(
    'Lead Frontend Developer для платформи онлайн-курсів',
    'Brightlane Learning',
    'Djinni',
    'Lead',
    ['React', 'TypeScript', 'Next.js'],
    2,
    0,
    'вчора',
  ),
  J(
    'Senior Data Engineer',
    'Роботодавця не розкрито',
    'LinkedIn',
    '',
    ['Python', 'Airflow', 'Spark', 'dbt'],
    0,
    1,
    '2 дні тому',
    { triage: true },
  ),
  J(
    'Senior ML Engineer, рекомендаційні системи для маркетплейсу',
    'Copperfield Retail',
    'Work.ua',
    'Senior',
    ['Python', 'PyTorch', 'MLOps', 'AWS', 'SQL', 'Docker'],
    4,
    0,
    '3 дні тому',
  ),
  J(
    'Senior QA Automation Engineer',
    'Bluefin Health',
    'DOU',
    'Senior',
    ['Playwright', 'TypeScript'],
    1,
    3,
    '5 днів тому',
  ),
]
const SUB_ROWS = ROWS.slice(0, 2).map((x, i) => ({ ...x, sub: [1, 2][i] }))
const HIDDEN_ROWS = [ROWS[2], ROWS[4]].map((x, i) => ({ ...x, hid: ['rSpam', 'rNotRelevant'][i] }))
const COUNTS = { tabNew: 42, tabSubmitted: 7, tabHidden: 15 }
const CARD = ROWS[0]
const SENIORS = [
  { name: 'Андрій Кравчук', kw: ['Go', 'Kafka', 'PostgreSQL'], st: '' },
  { name: 'Оксана Мельник', kw: ['Go', 'gRPC'], st: 'submitted', date: '12.11.2026' },
  { name: 'Віталій Бондар', kw: ['Go', 'Kubernetes'], st: 'stop' },
]
const SRC_IC = { DOU: 'globe', Djinni: 'briefcase', LinkedIn: 'network', 'Work.ua': 'building-2' }

// Chips that fit one line at this width; the rest go into «+N» (owner rule: one line plus «+N»).
let CHIPS = 3
const ROLE = {
  ADMIN: { scope: 'matchStudio', reason: 'reasonStudio' },
  HR: { scope: 'matchTeam', reason: 'reasonTeam' },
}
const FORBID = {
  ADMIN: ['matchTeam', 'reasonTeam'],
  HR: ['matchStudio', 'reasonStudio', 'hideAll', 'assignTeam'],
}

const Q_CSS = `
.jq{display:grid;grid-template-columns:40px minmax(0,1fr) 52px 44px;column-gap:12px;row-gap:4px;align-items:start;min-height:64px;padding:10px 4px 10px 16px;position:relative;background:var(--bg)}
.jq::after{content:'';position:absolute;left:68px;right:0;bottom:0;height:1px;background:var(--separator)}
.jq>.th{grid-column:1;grid-row:1 / span 3;width:40px;height:40px;border-radius:10px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:var(--muted-fg)}
.jq>.tt{grid-column:2;grid-row:1;font-size:16px;line-height:22px;font-weight:500;overflow-wrap:anywhere;min-width:0;color:inherit;text-decoration:none}
.jq>a.tt::before{content:'';position:absolute;inset:0}
.jq>.dt{grid-column:3;grid-row:1;display:flex;align-items:center;gap:4px;justify-content:flex-end;font-size:14px;line-height:22px;color:var(--muted-fg);white-space:nowrap;font-variant-numeric:tabular-nums}
.jq>.l2{grid-column:2 / 4;grid-row:2;display:flex;flex-wrap:wrap;column-gap:12px;font-size:13px;line-height:18px;color:var(--muted-fg);min-width:0}
.jq>.l2>*{overflow-wrap:anywhere}
.jq>.l3{grid-column:2 / 4;grid-row:3;display:flex;gap:6px;align-items:center;min-width:0;flex-wrap:nowrap}
.jq>.act{grid-column:4;grid-row:1 / span 3;align-self:center;position:relative;z-index:1}
.kw{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:6px;background:var(--surface);border:1px solid var(--border);font-size:12px;line-height:20px;white-space:nowrap;flex:none;color:var(--fg)}
.kw.more{color:var(--muted-fg)}
.narrow .jq{padding-left:12px;column-gap:10px;grid-template-columns:36px minmax(0,1fr) 52px 44px}
.narrow .jq>.th{width:36px;height:36px}
.narrow .jq::after{left:58px}
.swipe{position:relative;overflow:hidden}
.swipe>.under{position:absolute;right:0;top:0;bottom:0;width:96px;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:2px;background:var(--destructive);color:oklch(0.14 0.01 20);font-size:13px;font-weight:600;border:0}
.swipe>.jq{transform:translateX(-96px)}
.sk{display:inline-block}
.srch{display:flex;align-items:center;gap:8px;height:44px;border-radius:12px;background:var(--surface);padding:0 12px;color:var(--muted-fg);font-size:16px}
.chiprow{display:flex;gap:8px;padding:0 16px 10px;overflow-x:auto;scrollbar-width:none}
.chip{display:inline-flex;align-items:center;gap:6px;height:44px;padding:0 14px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;flex:none;background:var(--surface);color:var(--fg);border:1px solid var(--border)}
.chip.on{background:var(--yellow-subtle);border-color:oklch(0.32 0.06 85)}
.seg{display:flex;gap:4px;padding:3px;border-radius:12px;background:var(--surface);border:1px solid var(--border)}
.seg>[role=tab],.seg>[role=radio]{flex:1;min-width:0;height:44px;display:flex;align-items:center;justify-content:center;gap:6px;border-radius:9px;font-size:15px;font-weight:500;color:var(--muted-fg);white-space:nowrap}
.seg>[aria-selected=true],.seg>[aria-checked=true]{background:var(--raised);color:var(--fg)}
.seg .n{font-variant-numeric:tabular-nums;color:var(--muted-fg);font-weight:400}
.seg.d>[role=tab],.seg.d>[role=radio]{height:32px;font-size:14px;flex:none;padding:0 14px}
.sec{padding:16px 20px 4px}
dl[data-keytrack]{margin:0}
dl[data-keytrack]>.kv{display:grid;grid-template-columns:112px minmax(0,1fr);column-gap:16px;padding:10px 0;font-size:15px;line-height:20px;border-bottom:1px solid var(--separator)}
dl[data-keytrack]>.kv>dt{color:var(--muted-fg)}
dl[data-keytrack]>.kv>dd{margin:0;overflow-wrap:anywhere}
.clamp{max-height:88px;overflow:hidden;-webkit-mask-image:linear-gradient(to bottom,#000 55%,transparent);mask-image:linear-gradient(to bottom,#000 55%,transparent);font-size:15px;line-height:22px;margin:4px 0 0}
.snr{display:grid;grid-template-columns:minmax(0,1fr) max-content;column-gap:12px;row-gap:6px;padding:12px 0;border-bottom:1px solid var(--separator);align-items:center}
.snr>.nm{font-size:15px;line-height:20px;font-weight:500;overflow-wrap:anywhere}
.snr>.kws{grid-column:1;display:flex;gap:6px;flex-wrap:nowrap}
.snr>.go{grid-column:2;grid-row:1 / span 2}
.panelhead{display:flex;align-items:center;gap:8px;height:56px;padding:0 8px 0 20px;border-bottom:1px solid var(--border);flex:none}
.tbl th{position:sticky;top:0;background:var(--card);font-size:12px;font-weight:600;color:var(--muted-fg);height:36px;padding:0 12px;border-bottom:1px solid var(--border);white-space:nowrap;text-align:left}
.tbl td{height:40px;padding:8px 12px;border-bottom:1px solid var(--separator);overflow-wrap:anywhere;vertical-align:top;font-size:14px;line-height:22px}
.tbl tr[aria-selected=true] td{background:var(--raised)}
.tbl tr[aria-selected=true] td:first-child{box-shadow:inset 2px 0 0 var(--primary)}
.tbl .sub{font-size:13px;line-height:18px;color:var(--muted-fg)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.fld{display:flex;flex-direction:column;gap:6px;padding:0 20px}
.fld>label{font-size:13px;font-weight:500;color:var(--muted-fg)}
.fld .slot{min-height:18px}
`

const kwChips = (kw, n = CHIPS) =>
  `${kw
    .slice(0, n)
    .map((k) => fx(k, 'class="kw"'))
    .join('')}${kw.length > n ? fx(`+${kw.length - n}`, 'class="kw more"') : ''}`
const triagePill = `<span class="pill warn" style="height:22px;line-height:20px;font-size:12px;padding:0 8px;border-radius:6px;flex:none">${c('triage')}</span>`

// ---------- Row (phone / tablet) ----------
function row(x, role, { tab = 'new' } = {}) {
  const r = ROLE[role]
  const right =
    tab === 'hidden'
      ? `<span class="dt"></span>`
      : `<span class="dt" aria-label="${S[r.scope][0]}: ${x.match}">${icon('users', { size: 14 })}${fx(x.match, 'class="num"')}</span>`
  const l2 = `<span class="l2">${fx(x.company)}${fx(x.src)}${x.level ? fx(x.level) : ''}${fx(x.age)}${x.also ? fx(`+${x.also} джерела`) : ''}</span>`
  const l3 =
    tab === 'hidden'
      ? `<span class="l3">${c('hiddenBy', 'span', 'class="t-foot muted"')}${c(x.hid, 'span', 'class="t-foot"')}</span>`
      : tab === 'submitted'
        ? `<span class="l3"><span class="pill ok" style="height:22px;line-height:20px;font-size:12px;padding:0 8px;border-radius:6px;flex:none">${fx(x.sub, 'class="num"')} ${c('submittedN')}</span>${kwChips(x.kw, CHIPS - 1)}</span>`
        : `<span class="l3">${x.triage ? triagePill : kwChips(x.kw)}</span>`
  return `<div class="jq" data-trow><span class="th" aria-hidden="true">${icon(SRC_IC[x.src], { size: 18 })}</span><a class="tt" data-hit="44" href="#card">${fx(x.title)}</a>${right}${l2}${l3}<button type="button" class="iconbtn act" aria-haspopup="menu" aria-label="${S.actions[0]}: ${x.title}">${icon('ellipsis', { size: 20 })}</button></div>`
}
const skRow = (i) =>
  `<div class="jq" data-trow aria-hidden="true"><span class="th sk" style="border:0"></span><span class="tt"><span class="sk" style="width:${[190, 150, 170][i % 3]}px;height:14px"></span></span><span class="dt"><span class="sk" style="width:24px;height:12px"></span></span><span class="l2"><span class="sk" style="width:140px;height:10px"></span></span><span class="l3"><span class="sk" style="width:110px;height:20px"></span></span><span class="act" style="width:44px;height:44px"></span></div>`

function tabs(on = 'tabNew', touch = true) {
  return `<div class="seg${touch ? '' : ' d'}" role="tablist" aria-label="${S.tabsLabel[0]}" ${touch ? 'style="margin:0 16px 10px"' : 'style="width:fit-content"'}>${['tabNew', 'tabSubmitted', 'tabHidden'].map((k) => `<span role="tab" aria-selected="${k === on}">${c(k)}${fx(COUNTS[k], 'class="n"')}</span>`).join('')}</div>`
}
function toolbar({ q = '', on = false } = {}) {
  const search = `<div style="padding:0 16px 10px"><div class="srch" role="searchbox" aria-label="${S.search[0]}">${icon('search', { size: 18 })}${q ? fx(q, 'style="color:var(--fg)"') : c('search')}</div></div>`
  return `${search}<div class="chiprow"><span class="chip${on ? ' on' : ''}" role="button" aria-haspopup="dialog">${icon('sliders-horizontal', { size: 16 })}${c(on ? 'filtersOn' : 'filters')}</span><span class="chip" role="button" aria-haspopup="listbox" aria-label="${S.sortLabel[0]}: ${S.sortNew[0]}">${icon('arrow-down', { size: 15 })}${c('sortNew')}</span></div>`
}
const stateBlock = ({ ic, tone = 'var(--muted-fg)', title, text, action = '', alert = false }) =>
  `<div ${alert ? 'role="alert"' : ''} class="col" style="align-items:center;text-align:center;gap:6px;padding:48px 32px 24px">
  <span style="width:52px;height:52px;border-radius:16px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 24 })}</span>
  ${c(title, 'div', 'class="t-head" style="margin-top:10px"')}${text ? c(text, 'div', 'class="t-foot muted" style="max-width:320px"') : ''}${action ? `<div style="margin-top:14px">${action}</div>` : ''}</div>`
const btn = (k, cls = 'secondary', ic = '', h = 44, extra = '') =>
  `<button type="button" class="btn ${cls}" style="min-height:${h}px;${extra}">${ic ? icon(ic, { size: 18 }) : ''}${c(k)}</button>`
const banner = (k, ic, tone, action = '') =>
  `<div role="status" class="row" style="gap:8px;margin:0 12px 8px;padding:6px 6px 6px 12px;min-height:44px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px"><span style="color:${tone};flex:none">${icon(ic, { size: 16 })}</span>${c(k, 'span', 'class="grow"')}${action}</div>`
const footer = `<div role="status" aria-label="${S.loadingMore[0]}">${[0, 1].map(skRow).join('')}</div>`

function listBody(state, role) {
  const list = (rows, tab) =>
    `<div data-list>${rows.map((x) => row(x, role, { tab })).join('')}</div>`
  switch (state) {
    case 'loading':
      return `${tabs()}${toolbar()}<div role="status" aria-label="${S.loading[0]}">${[0, 1, 2, 3, 4].map(skRow).join('')}</div>`
    case 'empty':
      return `${tabs()}${toolbar()}${stateBlock({ ic: 'inbox', title: 'emptyTitle', text: 'emptyText' })}`
    case 'filtered':
      return `${tabs()}${toolbar({ q: 'Rust', on: true })}${stateBlock({ ic: 'search-x', title: 'noMatchTitle', text: 'noMatchText', action: btn('resetFilters') })}`
    case 'error':
      return `${tabs()}${toolbar()}${stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: btn('retry', 'secondary', 'rotate-cw'), alert: true })}`
    case 'no-team':
      return `${stateBlock({ ic: 'users', title: 'noTeamTitle', text: 'noTeamText' })}`
    case 'offline':
      return `${banner('offline', 'wifi-off', 'var(--warning)')}${tabs()}${toolbar()}${list(ROWS, 'new')}`
    case 'updates':
      return `${tabs()}${toolbar()}${banner('updates', 'refresh-cw', 'var(--primary)', `<button type="button" class="btn ghost" style="min-height:36px;padding:0 10px;color:var(--primary)" data-hit="44">${c('showUpdates')}</button>`)}${list(ROWS, 'new')}`
    case 'submitted':
      return `${tabs('tabSubmitted')}${toolbar()}${list(SUB_ROWS, 'submitted')}`
    case 'hidden':
      return `${tabs('tabHidden')}${toolbar()}${list(HIDDEN_ROWS, 'hidden')}`
    case 'swipe':
      return `${tabs()}${toolbar()}<div data-list>${row(ROWS[0], role)}<div class="swipe"><button type="button" class="under">${icon('eye-off', { size: 20 })}${c('hide')}</button>${row(ROWS[1], role)}</div>${ROWS.slice(
        2,
      )
        .map((x) => row(x, role))
        .join('')}</div>`
    case 'more':
      return `${tabs()}${toolbar()}${list(ROWS.slice(2), 'new')}${footer}`
    default:
      return `${tabs()}${toolbar()}${list(ROWS, 'new')}`
  }
}

// ---------- Card (sheet / panel) ----------
const kv = (k, v) => `<div class="kv">${c(k, 'dt')}<dd>${v}</dd></div>`
const secHead = (k) => c(k, 'h3', 'class="t-over" style="margin:0 0 4px;font-size:12px"')
function seniorRow(s, touch) {
  const h = touch ? 44 : 32
  const go =
    s.st === 'submitted'
      ? `<span class="pill ok" style="flex:none">${c('submitted')} ${fx(s.date, 'class="num"')}</span>`
      : s.st === 'stop'
        ? `<span class="pill err" style="flex:none">${c('stopListed')}</span>`
        : `<button type="button" class="btn secondary" style="min-height:${h}px;padding:0 12px">${c('submit')}</button>`
  return `<div class="snr"><span class="nm">${fx(s.name)}</span><span class="go">${go}</span><span class="kws">${kwChips(s.kw, 3)}</span></div>`
}
function cardBody(role, touch) {
  return `<div style="padding:4px 20px 0">${fx(CARD.title, 'role="heading" aria-level="2" class="t-head" style="display:block;overflow-wrap:anywhere"')}</div>
  <div class="sec" style="padding-top:8px"><dl data-keytrack>${kv('kCompany', fx(CARD.company))}${kv('kSource', fx(CARD.src))}${kv('kLevel', fx(CARD.level))}${kv('kSalary', fx('€4 500–5 500 на місяць', 'class="num"'))}${kv('kPublished', fx(CARD.age))}${kv('kAlso', fx('Djinni, LinkedIn'))}</dl></div>
  <div class="sec">${secHead('secStack')}<div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px">${CARD.kw.map((k) => fx(k, 'class="kw"')).join('')}</div></div>
  <div class="sec">${secHead('secSeniors')}${SENIORS.map((s) => seniorRow(s, touch)).join('')}</div>
  <div class="sec">${secHead('secText')}<p class="clamp">${fx('Northwind Pay будує платіжну платформу для малого бізнесу в ЄС. Шукаємо інженера, який візьме на себе сервіс розрахунків, черги подій у Kafka і контракти gRPC між командами. Стек: Go 1.23, PostgreSQL, Kubernetes. Повністю віддалено, часовий пояс Європи.')}</p><button type="button" class="btn ghost" style="padding:0;min-height:44px;color:var(--primary)">${c('readMore')}</button></div>`
}
function cardFoot(role, touch, phone = false) {
  const h = touch ? 44 : 36
  const more =
    role === 'ADMIN'
      ? `<button type="button" class="iconbtn" aria-haspopup="menu" aria-label="${S.actions[0]}" style="width:${h}px;height:${h}px;border:1px solid var(--input-border);border-radius:12px;flex:none">${icon('ellipsis', { size: 18 })}</button>`
      : ''
  // Owner 2026-12-06 (overlay fit): the actions wrap instead of running past the panel edge; the primary
  // takes the first line full width when the row is too narrow.
  return `<div class="row" style="gap:8px;padding:12px 20px ${phone ? 4 : 12}px;border-top:1px solid var(--border);flex:none;flex-wrap:wrap;justify-content:flex-end">${btn('openSource', 'primary', 'external-link', h, 'flex:1 0 200px;padding:0 8px')}${phone ? `<button type="button" class="iconbtn" aria-label="${S.hide[0]}" style="width:${h}px;height:${h}px;border:1px solid var(--input-border);border-radius:12px;flex:none">${icon('eye-off', { size: 18 })}</button>` : btn('hide', 'secondary', 'eye-off', h, 'flex:none;padding:0 14px')}${more}</div>`
}

// ---------- Filters ----------
const fld = (k, inner, opt = false) =>
  `<div class="fld"><label>${c(k)}${opt ? ` ${c('optional', 'span', 'style="font-weight:400"')}` : ''}</label>${inner}<div class="slot"></div></div>`
const segPick = (keys, on, label) =>
  `<div class="seg" role="radiogroup" aria-label="${S[label][0]}">${keys.map((k) => `<span role="radio" aria-checked="${k === on}">${c(k)}</span>`).join('')}</div>`
function filtersBody() {
  const src = `<div class="row" style="gap:8px;flex-wrap:wrap">${['DOU', 'Djinni', 'LinkedIn', 'Work.ua'].map((s, i) => `<span class="chip${i < 2 ? ' on' : ''}" role="checkbox" aria-checked="${i < 2}">${fx(s)}</span>`).join('')}</div>`
  return `<div class="col" style="gap:2px;padding-top:8px">${fld('fSource', src)}${fld('fMatchType', segPick(['mAny', 'mStack', 'mTriage'], 'mStack', 'fMatchType'))}${fld('fSalary', `<div class="row" style="gap:8px"><div class="input" role="textbox" style="flex:1;min-width:0">${c('fSalaryPh', 'span', 'class="muted"')}</div><span class="pill" data-foundation style="flex:none;height:48px;padding:0 12px;border-radius:12px">EUR</span></div>`, true)}${fld('fSourceStatus', segPick(['sOpen', 'sAll'], 'sOpen', 'fSourceStatus'))}</div>`
}

// ---------- Hide: reason picker, undo, hide for everyone ----------
const reasonList = (role, touch) =>
  `${c(ROLE[role].reason, 'div', 'class="t-foot muted" style="padding:0 20px 8px"')}<div class="col" style="padding:0 12px"><div role="radiogroup" aria-label="${S.reasonTitle[0]}">${['rNotRelevant', 'rSpam', 'rDeadLink'].map((k, i) => `<div role="radio" aria-checked="${i === 0}" tabindex="${i === 0 ? 0 : -1}" class="row" style="min-height:${touch ? 48 : 36}px;gap:12px;padding:0 8px;color:var(--fg);font-size:16px;border-bottom:1px solid var(--separator)"><span aria-hidden="true" style="flex:none;width:20px;height:20px;border-radius:10px;border:2px solid ${i === 0 ? 'var(--primary)' : 'var(--input-border)'};display:grid;place-items:center">${i === 0 ? '<i style="width:10px;height:10px;border-radius:5px;background:var(--primary)"></i>' : ''}</span>${c(k, 'span', 'class="grow"')}</div>`).join('')}</div></div>`
const floatBox = (pos, inner, h = 52) =>
  `<div data-ov data-float class="row" style="position:absolute;z-index:80;gap:10px;min-height:${h}px;padding:4px 4px 4px 12px;border-radius:14px;background:oklch(0.2 0.006 85);border:1px solid oklch(0.28 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);font-size:14px;line-height:18px;${pos}">${inner}</div>`
// Owner R1: the foundation snackbar, one line, no icon; bottom centre on every width.
const undoToast = (w, b = 44) =>
  snackbar(c('hiddenToast'), c('cancel'), {
    bottom: w < 640 ? TABBAR_H + safeBottom(w) + 8 : 24,
    btn: b,
  })
const confirmBody = () =>
  `${c('hideAllTitle', 'div', 'class="t-head" style="padding:0 20px"')}${c('hideAllText', 'div', 'class="t-foot muted" style="padding:4px 20px 0"')}<dl data-keytrack style="padding:8px 20px">${kv('kVacancy', fx(CARD.title))}${kv('kCompany', fx(CARD.company))}${kv('kReason', c('rSpam'))}</dl>`

// ---------- Overlay plumbing ----------
const scrim = '<div class="scrim" style="z-index:70"></div>'
const panelW = (w) => (w < 1024 ? 400 : w < 1440 ? 420 : 480)
function sheet(w, { label, bar, lead = 'close', inner, foot = '', top = 54, alert = false }) {
  return `<div class="scrim"></div><div class="sheet" data-ov role="${alert ? 'alertdialog' : 'dialog'}" aria-modal="true" aria-label="${label}" style="${top ? `top:${w <= 320 ? 20 : top}px;` : ''}display:flex;flex-direction:column">
  <div class="grabber" aria-hidden="true"></div>
  <div class="sheethead" style="--side:100px"><div class="a"><button type="button" class="btn ghost" style="padding:0 8px;font-weight:400">${c(lead)}</button></div>${c(bar, 'div', 'class="t"')}<div class="a r"></div></div>
  <div style="flex:1;min-height:0;overflow:hidden">${inner}</div><div style="padding-bottom:${safeBottom(w)}px">${foot}</div></div>`
}
function panel(w, { label, head, inner, foot = '', modal }) {
  const touch = w < 1024
  return `<aside data-ov role="dialog" ${modal ? 'aria-modal="true"' : ''} aria-label="${label}" class="col" style="${modal ? 'position:absolute;right:0;top:0;bottom:0;z-index:75;box-shadow:-20px 0 60px oklch(0 0 0 / 0.5);' : 'flex:none;'}width:${panelW(w)}px;background:var(--popover);border-left:1px solid var(--border)">
  <div class="panelhead" data-panehead>${head}<button type="button" class="iconbtn" aria-label="${S.close[0]}" style="width:${touch ? 44 : 36}px;height:${touch ? 44 : 36}px">${icon('x', { size: 18 })}</button></div>
  <div style="flex:1;min-height:0;overflow:hidden;padding-top:8px">${inner}</div>${foot}</aside>`
}
function overlayFor(ov, w, role) {
  const touch = w < 1024
  const modal = w < 1440
  const isPhone = w < 640
  const side = (p) => (modal || touch ? { overlay: scrim + p, sel: 0 } : { side: p, sel: 0 })
  if (ov === 'card') {
    if (isPhone)
      return {
        overlay: sheet(w, {
          label: CARD.title,
          bar: 'cardBar',
          inner: cardBody(role, true),
          foot: cardFoot(role, true, true),
        }),
        sel: 0,
      }
    return side(
      panel(w, {
        label: CARD.title,
        head: c('cardBar', 'div', 'class="grow t-head"'),
        inner: cardBody(role, touch),
        foot: cardFoot(role, touch),
        modal,
      }),
    )
  }
  if (ov === 'filters') {
    const foot = (h) =>
      `<div class="row" style="gap:8px;padding:12px 20px;border-top:1px solid var(--border);flex-wrap:wrap-reverse">${btn('resetFilters', 'secondary', '', h, 'flex:1 0 auto')}${btn('apply', 'primary', '', h, 'flex:1 0 auto')}</div>`
    if (isPhone)
      return {
        overlay: sheet(w, {
          label: S.filtersTitle[0],
          bar: 'filtersTitle',
          lead: 'cancel',
          inner: filtersBody(),
          foot: foot(48),
        }),
      }
    const p = panel(w, {
      label: S.filtersTitle[0],
      head: c('filtersTitle', 'div', 'class="grow t-head"'),
      inner: filtersBody(),
      foot: foot(touch ? 44 : 36),
      modal,
    })
    return modal || touch ? { overlay: scrim + p } : { side: p }
  }
  if (ov === 'reasons') {
    const inner = `${c('reasonTitle', 'div', 'class="t-head" style="padding:0 20px 4px"')}${reasonList(role, touch)}`
    if (isPhone)
      return {
        overlay: `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${S.reasonTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${inner}<div class="col" style="gap:8px;padding:12px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn primary" style="width:100%">${c('hide')}</button><button type="button" class="btn secondary" style="width:100%;font-weight:700">${c('cancel')}</button></div></div>`,
      }
    return {
      overlay: `${scrim}<div data-ov role="dialog" aria-modal="true" aria-label="${S.reasonTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:400px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${inner}<div class="row" style="gap:8px;padding:12px 20px 0;justify-content:flex-end">${btn('cancel', 'secondary', '', touch ? 44 : 36)}${btn('hide', 'primary', '', touch ? 44 : 36)}</div></div>`,
    }
  }
  if (ov === 'undo') {
    return { overlay: undoToast(w, touch ? 44 : 32) }
  }
  if (ov === 'hide-all') {
    const h = touch ? 44 : 36
    if (isPhone)
      return {
        overlay: `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${S.hideAllTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${confirmBody()}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn secondary" style="color:var(--destructive)">${c('hideAll')}</button><button type="button" class="btn secondary" style="font-weight:700">${c('keep')}</button></div></div>`,
      }
    return {
      overlay: `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${S.hideAllTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${confirmBody()}<div class="row" style="gap:8px;padding:8px 20px 0;justify-content:flex-end">${btn('keep', 'secondary', '', h)}${btn('hideAll', 'secondary', '', h, 'color:var(--destructive)')}</div></div>`,
    }
  }
  return {}
}

// ---------- Phone ----------
function phoneFrame(w, h, role, state, overlay) {
  const html = tabScreen({
    w,
    h,
    role,
    active: '/job-queue',
    title: S.title[0],
    body: `<div data-screen>${listBody(state, role)}</div>`,
    overlay,
    showFab: false,
    search: false,
  })
  return html.replace(
    /<div class="t-large">([^<]*)<\/div>/,
    '<h1 class="t-large" style="margin:0">$1</h1>',
  )
}

// ---------- Tablet ----------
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
  if (!shown.includes('/job-queue')) shown.splice(shown.length - 1, 1, '/job-queue')
  const item = (d, on, label, ic) =>
    `<div class="col" ${on ? 'aria-current="page"' : ''} style="align-items:center;gap:4px;width:68px;padding:8px 0;border-radius:14px;${on ? 'background:var(--raised)' : ''};color:${on ? 'var(--fg)' : 'var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(ic, { size: 24, stroke: on ? 2.1 : 1.75 })}</span><span style="font-size:11px;line-height:13px;font-weight:500;text-align:center;max-width:66px">${label}</span></div>`
  return `<nav aria-label="Основна навігація" class="col" style="width:80px;flex:none;align-items:center;gap:2px;padding:12px 0 20px;border-right:1px solid var(--border);background:oklch(0.095 0.002 85)">
  ${brandMark(36)}<div style="height:10px"></div>
  <div aria-label="Створити" role="button" style="width:52px;height:52px;border-radius:16px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;margin-bottom:10px">${icon('plus', { size: 24, stroke: 2.4 })}</div>
  ${shown.map((d) => item(d, d === '/job-queue', d === '/job-queue' ? 'Черга' : DEST[d].label, DEST[d].icon)).join('')}${item('more', false, 'Ще', 'ellipsis')}
  <div style="flex:1"></div></nav>`
}
function tabletFrame(w, h, { role, state, overlay }) {
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(role, h)}
  <section aria-label="${S.title[0]}" class="col grow" style="min-width:0">
  <div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><h1 class="grow t-title" style="margin:0">${S.title[0]}</h1><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>
  <div data-screen style="flex:1;min-height:0;overflow:hidden;max-width:640px">${listBody(state, role)}</div></section>${overlay}</div>
  <div class="homebar" style="width:180px"></div></div>`
}

// ---------- Desktop ----------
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
            const on = d === '/job-queue'
            return `<div class="row" ${on ? 'aria-current="page"' : ''} style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:${on ? 600 : 500};${on ? 'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary)' : 'color:var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(DEST[d].icon, { size: 17 })}</span><span class="grow">${DEST[d].label}</span></div>`
          })
          .join('')}`,
    )
    .join('')}<div style="flex:1"></div></nav>`
}
function deskToolbar({ q = '', on = false, tab = 'tabNew' } = {}) {
  const b = (inner, pressed = false, extra = '') =>
    `<button type="button" class="row" ${extra} style="gap:6px;height:32px;padding:0 10px;border-radius:8px;font-size:13px;white-space:nowrap;${pressed ? 'background:var(--yellow-subtle);border:1px solid oklch(0.32 0.06 85);color:var(--fg)' : 'background:none;border:1px solid var(--input-border);color:var(--muted-fg)'}">${inner}</button>`
  return `<div class="row" style="gap:8px;flex:none;flex-wrap:wrap">${tabs(tab, false).replace('style="width:fit-content"', 'style="width:fit-content;margin-right:8px"')}<span class="row" role="searchbox" aria-label="${S.search[0]}" style="gap:8px;height:32px;width:240px;padding:0 10px;border-radius:8px;background:var(--surface);border:1px solid var(--input-border);color:var(--muted-fg);font-size:13px">${icon('search', { size: 14 })}${q ? fx(q, 'class="grow" style="color:var(--fg)"') : c('search', 'span', 'class="grow"')}</span>${b(`${icon('sliders-horizontal', { size: 14 })}${c(on ? 'filtersOn' : 'filters')}`, on, 'aria-haspopup="dialog"')}${b(`${icon('arrow-down', { size: 13 })}${c('sortNew')}`, false, `aria-haspopup="listbox" aria-label="${S.sortLabel[0]}: ${S.sortNew[0]}"`)}</div>`
}
const card = (inner) =>
  `<div class="grow" style="min-height:0;overflow:hidden;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)">${inner}</div>`
function qTable(rows, { role, w, tab = 'new', sel = -1, skeleton = false, panel = false }) {
  const r = ROLE[role]
  const wide = w - (panel ? panelW(w) : 0) >= 1180
  const cols = [
    ['colVacancy', 'auto'],
    ['colLevel', 84],
    ['colMatch', 72],
    ...(wide ? [['colSources', 88]] : []),
    ['colPublished', 120],
  ]
  const head = `<tr>${cols.map(([k]) => `<th scope="col">${c(k)}</th>`).join('')}<th scope="col" style="width:48px">${c('actions', 'span', 'class="sr"')}</th></tr>`
  const colg = `<colgroup>${cols.map(([, cw]) => `<col${cw === 'auto' ? '' : ` style="width:${cw}px"`}>`).join('')}<col style="width:48px"></colgroup>`
  const sk = (wd) =>
    `<span class="sk" style="width:${wd}px;height:12px;vertical-align:middle"></span>`
  const tr = (x, i) =>
    skeleton
      ? `<tr data-trow aria-hidden="true"><td>${sk([280, 220, 250][i % 3])}<div style="margin-top:6px">${sk(160)}</div></td><td>${sk(50)}</td><td>${sk(20)}</td>${wide ? `<td>${sk(20)}</td>` : ''}<td>${sk(80)}</td><td></td></tr>`
      : `<tr data-trow ${i === sel ? 'aria-selected="true"' : ''}><td><div class="row" style="gap:10px;align-items:flex-start"><span aria-hidden="true" style="flex:none;color:var(--muted-fg);display:grid;height:22px;place-items:center">${icon(SRC_IC[x.src], { size: 16 })}</span><div style="min-width:0"><a href="#card" style="color:inherit;text-decoration:none;display:block;min-height:24px;font-weight:500">${fx(x.title)}</a><div class="sub">${fx(`${x.company}, ${x.src}`)}</div><div class="row" style="gap:6px;margin-top:6px">${tab === 'hidden' ? `${c('hiddenBy', 'span', 'class="sub"')}${c(x.hid, 'span', 'class="sub" style="color:var(--fg)"')}` : x.triage ? triagePill : kwChips(x.kw, 5)}</div></div></div></td><td class="muted">${x.level ? fx(x.level) : ''}</td><td class="num"><span aria-label="${S[r.scope][0]}: ${x.match}">${fx(x.match)}</span></td>${wide ? `<td class="muted num">${x.also ? fx(`+${x.also}`) : ''}</td>` : ''}<td class="muted" style="white-space:nowrap">${fx(x.age)}</td><td style="padding:2px 6px;text-align:center"><button type="button" class="iconbtn" aria-haspopup="menu" aria-label="${S.actions[0]}: ${x.title}" style="width:36px;height:36px">${icon('ellipsis', { size: 16 })}</button></td></tr>`
  const body = skeleton ? [0, 1, 2, 3, 4].map((i) => tr(null, i)) : rows.map(tr)
  return `<table class="tbl" aria-label="${S.title[0]}" style="width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0">${colg}<thead>${head}</thead><tbody>${body.join('')}</tbody></table>`
}
function deskBody(state, role, w, { sel = -1, panel = false } = {}) {
  const t = (rows, o = {}) => card(qTable(rows, { role, w, sel, panel, ...o }))
  const tb = (o = {}) =>
    deskToolbar({
      ...o,
      tab: { submitted: 'tabSubmitted', hidden: 'tabHidden' }[state] ?? 'tabNew',
    })
  switch (state) {
    case 'loading':
      return `${tb()}<div role="status" aria-label="${S.loading[0]}" class="grow col" style="min-height:0">${t([], { skeleton: true })}</div>`
    case 'empty':
      return `${tb()}${card(stateBlock({ ic: 'inbox', title: 'emptyTitle', text: 'emptyText' }))}`
    case 'filtered':
      return `${tb({ q: 'Rust', on: true })}${card(stateBlock({ ic: 'search-x', title: 'noMatchTitle', text: 'noMatchText', action: btn('resetFilters', 'secondary', '', 36) }))}`
    case 'error':
      return `${tb()}${card(stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: btn('retry', 'secondary', 'rotate-cw', 36), alert: true }))}`
    case 'no-team':
      return card(stateBlock({ ic: 'users', title: 'noTeamTitle', text: 'noTeamText' }))
    case 'offline':
      return `${banner('offline', 'wifi-off', 'var(--warning)').replace('margin:0 12px 8px', 'margin:0')}${tb()}${t(ROWS)}`
    case 'updates':
      return `${tb()}${banner('updates', 'refresh-cw', 'var(--primary)', `<button type="button" class="btn ghost" style="min-height:32px;padding:0 10px;color:var(--primary)">${c('showUpdates')}</button>`).replace('margin:0 12px 8px', 'margin:0')}${t(ROWS)}`
    case 'submitted':
      return `${tb()}${t(SUB_ROWS)}`
    case 'hidden':
      return `${tb()}${t(HIDDEN_ROWS, { tab: 'hidden' })}`
    case 'more':
      return `${tb()}${card(`${qTable(ROWS.slice(2), { role, w })}${footer}`)}`
    default:
      return `${tb()}${t(ROWS)}`
  }
}
function desktopFrame(w, h, { role, state, overlay = '', side = '', sel = -1 }) {
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar(role)}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)">
    <div class="grow row" style="gap:8px;font-size:14px"><span class="muted">Найм</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${S.title[0]}</h1></div>
    <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button></header>
  <div class="row grow" style="min-height:0;align-items:stretch"><div class="col grow" data-screen style="min-width:0;min-height:0;padding:20px 24px 24px;gap:14px;${w >= 1440 ? 'max-width:1320px' : ''}">${deskBody(state, role, w, { sel, panel: !!side })}</div>${side}</div></main>${overlay}</div>`
}

// ---------- Frame matrix ----------
const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]
const wrap = (html, w) => page(`<style>${Q_CSS}</style>${html}`, { width: w })
function frameFor(base, w, h, { role = 'ADMIN', state = 'list', ov = '' } = {}) {
  CHIPS = w <= 320 ? 2 : w < 640 ? 3 : 4
  const o = overlayFor(ov, w, role)
  let html
  if (w < 640) html = phoneFrame(w, h, role, state, o.overlay ?? '')
  else if (w < 1024) html = tabletFrame(w, h, { role, state, overlay: o.overlay ?? '' })
  else
    html = desktopFrame(w, h, {
      role,
      state,
      overlay: o.overlay ?? '',
      side: o.side ?? '',
      sel: o.sel ?? -1,
    })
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
  ['updates', { state: 'updates' }],
  ['load-more', { state: 'more' }],
  ['submitted', { state: 'submitted' }],
  ['hidden', { state: 'hidden' }],
  ['swipe', { state: 'swipe' }],
  ['reasons', { ov: 'reasons' }],
  ['hide-undo', { ov: 'undo' }],
  ['filters', { ov: 'filters' }],
  ['card', { ov: 'card' }],
  ['hide-all', { ov: 'hide-all' }],
  ['hr', { role: 'HR' }],
  ['hr-card', { role: 'HR', ov: 'card' }],
  ['hr-reasons', { role: 'HR', ov: 'reasons' }],
  ['hr-no-team', { role: 'HR', state: 'no-team' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
