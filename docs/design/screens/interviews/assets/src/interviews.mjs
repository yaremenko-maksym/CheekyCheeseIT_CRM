// Interviews (Task 6.3) HTML prototypes on the foundation v2 tokens and helpers: a stage-segmented list on
// phone and tablet, the board on desktop, and the unmatched recordings page.

import { icon, page, phone, safeBottom } from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabScreen, tabBar, topBar, TABBAR_H } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

// ---------- Strings (key -> [uk, en]); every visible screen string comes from here ----------
export const strings = {
  title: ['Співбесіди', 'Interviews'],
  add: ['Нова співбесіда', 'New interview'],
  stageLabel: ['Стадія', 'Stage'],
  SUBMITTED: ['Надіслано', 'Submitted'],
  HR_SCREEN: ['HR-скринінг', 'HR screen'],
  ENGLISH_CHECK: ['Англійська', 'English'],
  TECH_INTERVIEW: ['Технічна', 'Technical'],
  FINAL_INTERVIEW: ['Фінальна', 'Final'],
  CLIENT_INTERVIEW: ['З клієнтом', 'Client'],
  OFFER_RECEIVED: ['Оффер', 'Offer'],
  HIRED: ['Найнято', 'Hired'],
  REJECTED: ['Відмова', 'Rejected'],
  seniorAll: ['Сеньйор: усі', 'Senior: all'],
  profile: ['Профіль', 'Profile'],
  unmatched: ['Неприв’язані записи', 'Unmatched recordings'],
  actions: ['Дії', 'Actions'],
  call: ['Дзвінок', 'Call'],
  move: ['Перемістити', 'Move'],
  moveTitle: ['Перемістити на стадію', 'Move to stage'],
  current: ['зараз', 'now'],
  cancel: ['Скасувати', 'Cancel'],
  movedToast: ['Перенесено на стадію «Технічна»', 'Moved to the «Technical» stage'],
  emptyTitle: ['На цій стадії немає співбесід', 'No interviews at this stage'],
  emptyText: [
    'Співбесіда з’явиться тут, коли її перемістять на цю стадію.',
    'An interview appears here once it is moved to this stage.',
  ],
  errorTitle: ['Не вдалося завантажити співбесіди', 'Could not load interviews'],
  errorText: ['Перевірте з’єднання та спробуйте ще раз.', 'Check the connection and try again.'],
  retry: ['Спробувати ще раз', 'Try again'],
  loading: ['Завантаження співбесід', 'Loading interviews'],
  noTeamTitle: ['У вас немає активної команди', 'You have no active team'],
  noTeamText: [
    'Доступ до співбесід відкриється, щойно ви створите або оберете команду.',
    'Interviews open once you create or choose a team.',
  ],
  noTeamAction: ['Створити або обрати команду', 'Create or choose a team'],
  detailBar: ['Співбесіда', 'Interview'],
  close: ['Закрити', 'Close'],
  kSenior: ['Сеньйор', 'Senior'],
  kHr: ['HR', 'HR'],
  kStage: ['Стадія', 'Stage'],
  kVacancy: ['Вакансія', 'Vacancy'],
  kDomain: ['Домен', 'Domain'],
  kStack: ['Стек технологій', 'Tech stack'],
  kPay: ['Тип оплати', 'Payment type'],
  kTeam: ['Розмір команди', 'Team size'],
  kCreated: ['Створено', 'Created'],
  openVacancy: ['Відкрити вакансію', 'Open vacancy'],
  join: ['Приєднатися до дзвінка', 'Join the call'],
  edit: ['Редагувати', 'Edit'],
  notesSenior: ['Нотатки сеньйора', 'Senior notes'],
  notesGeneral: ['Загальні нотатки', 'General notes'],
  readMore: ['Читати повністю', 'Read in full'],
  delete: ['Видалити співбесіду', 'Delete interview'],
  delTitle: ['Видалити співбесіду?', 'Delete interview?'],
  delText: ['Співбесіду буде видалено безповоротно.', 'The interview will be deleted for good.'],
  kCompany: ['Компанія', 'Company'],
  deleteShort: ['Видалити', 'Delete'],
  hiredTitle: ['Створити проєкт?', 'Create a project?'],
  hiredText: [
    'Проєкт буде створено на основі цієї співбесіди.',
    'The project will be created from this interview.',
  ],
  hiredYes: ['Так, перейти', 'Yes, continue'],
  // a move to HIRED creates a DRAFT project and a senior approval in one transaction: confirm first, no undo
  hcTitle: ['Перемістити на стадію «Найнято»?', 'Move to the «Hired» stage?'],
  hcText: [
    'Буде створено чернетку проєкту і запит на погодження для сеньйора. Скасувати цей перехід потім не вийде.',
    'This creates a draft project and an approval request for the senior. The move cannot be undone afterwards.',
  ],
  hcYes: ['Перемістити', 'Move'],
  hiredNo: ['Ні', 'No'],
  formTitle: ['Нова співбесіда', 'New interview'],
  fCompany: ['Назва компанії', 'Company name'],
  fCompanyPh: ['Наприклад, Northwind Pay', 'For example, Northwind Pay'],
  fVacancy: ['Посилання на вакансію', 'Vacancy link'],
  fSenior: ['Сеньйор', 'Senior'],
  fStage: ['Стадія', 'Stage'],
  optional: ['(необов’язково)', '(optional)'],
  create: ['Створити', 'Create'],
  unTitle: ['Неприв’язані записи', 'Unmatched recordings'],
  unLead: [
    'Записи Meeting Recorder, для яких співбесіду потрібно обрати вручну.',
    'Meeting Recorder recordings that need an interview chosen by hand.',
  ],
  back: ['Співбесіди', 'Interviews'],
  trReady: ['Транскрипт готовий', 'Transcript ready'],
  trWork: ['Транскрипт обробляється', 'Transcript in progress'],
  anReady: ['Аналіз готовий', 'Analysis ready'],
  anWork: ['Аналіз обробляється', 'Analysis in progress'],
  maybe: ['Можливий збіг', 'Possible match'],
  noMatch: ['Збіг не знайдено', 'No match found'],
  link: ['Прив’язати', 'Link'],
  unEmptyTitle: ['Неприв’язаних записів немає', 'No unmatched recordings'],
  unEmptyText: [
    'Кожен запис уже прив’язано до співбесіди.',
    'Every recording is linked to an interview.',
  ],
}

const S = strings
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`

// ---------- Data (invented) ----------
const STAGES = [
  'SUBMITTED',
  'HR_SCREEN',
  'ENGLISH_CHECK',
  'TECH_INTERVIEW',
  'FINAL_INTERVIEW',
  'CLIENT_INTERVIEW',
  'OFFER_RECEIVED',
  'HIRED',
  'REJECTED',
]
const COUNT = {
  SUBMITTED: 3,
  HR_SCREEN: 4,
  ENGLISH_CHECK: 2,
  TECH_INTERVIEW: 5,
  FINAL_INTERVIEW: 1,
  CLIENT_INTERVIEW: 2,
  OFFER_RECEIVED: 1,
  HIRED: 6,
  REJECTED: 9,
}
const SENIOR_COUNT = {
  SUBMITTED: 1,
  HR_SCREEN: 1,
  ENGLISH_CHECK: 0,
  TECH_INTERVIEW: 2,
  FINAL_INTERVIEW: 0,
  CLIENT_INTERVIEW: 1,
  OFFER_RECEIVED: 0,
  HIRED: 2,
  REJECTED: 3,
}
const I = (company, senior, hr, date, stage, callUrl = false) => ({
  company,
  senior,
  hr,
  date,
  stage,
  callUrl,
})
const ROWS = [
  I('Northwind Pay', 'Андрій Кравчук', 'Ірина Савчук', '18.11, 14:00', 'TECH_INTERVIEW', true),
  I(
    'Brightlane Learning, платформа онлайн-курсів для шкіл',
    'Оксана Мельник',
    'Ірина Савчук',
    '19.11, 11:30',
    'TECH_INTERVIEW',
    true,
  ),
  I('Copperfield Retail', 'Віталій Бондар', 'Марта Гнатюк', '20.11, 16:00', 'TECH_INTERVIEW'),
  I('Bluefin Health', 'Андрій Кравчук', 'Марта Гнатюк', '21.11, 10:00', 'TECH_INTERVIEW', true),
  I('Kestrel Logistics', 'Оксана Мельник', 'Ірина Савчук', '24.11, 15:00', 'TECH_INTERVIEW'),
]
const BOARD = {
  SUBMITTED: [
    I('Harbor Analytics', 'Віталій Бондар', 'Ірина Савчук', '17.11', 'SUBMITTED'),
    I('Pinecrest Media', 'Оксана Мельник', 'Марта Гнатюк', '16.11', 'SUBMITTED'),
  ],
  HR_SCREEN: [
    I('Bluefin Health', 'Андрій Кравчук', 'Марта Гнатюк', '15.11', 'HR_SCREEN', true),
    I('Arcadia Games', 'Віталій Бондар', 'Ірина Савчук', '14.11', 'HR_SCREEN'),
  ],
  ENGLISH_CHECK: [
    I('Lumen Robotics', 'Оксана Мельник', 'Ірина Савчук', '13.11', 'ENGLISH_CHECK', true),
  ],
  TECH_INTERVIEW: ROWS.slice(0, 3),
  FINAL_INTERVIEW: [
    I('Orchid Bank', 'Андрій Кравчук', 'Марта Гнатюк', '12.11', 'FINAL_INTERVIEW', true),
  ],
  CLIENT_INTERVIEW: [
    I('Silverline Travel', 'Віталій Бондар', 'Ірина Савчук', '11.11', 'CLIENT_INTERVIEW'),
  ],
  OFFER_RECEIVED: [
    I('Quartz Insurance', 'Оксана Мельник', 'Марта Гнатюк', '10.11', 'OFFER_RECEIVED'),
  ],
  HIRED: [I('Atlas Freight', 'Андрій Кравчук', 'Ірина Савчук', '01.11', 'HIRED')],
  REJECTED: [I('Nimbus Cloud', 'Віталій Бондар', 'Марта Гнатюк', '28.10', 'REJECTED')],
}
const DETAIL = ROWS[0]
const RECS = [
  {
    title: 'Northwind Pay, технічна співбесіда',
    date: '17.11.2026, 14:05',
    tr: 'trReady',
    an: 'anReady',
    match: 'Northwind Pay, Андрій Кравчук',
  },
  {
    title: 'Співбесіда з HR, без назви',
    date: '16.11.2026, 11:32',
    tr: 'trReady',
    an: 'anWork',
    match: '',
  },
  {
    title: 'Lumen Robotics, англійська',
    date: '13.11.2026, 09:58',
    tr: 'trWork',
    an: 'anWork',
    match: 'Lumen Robotics, Оксана Мельник',
  },
]
const ROLE = {
  ADMIN: { senior: true, del: true, unmatched: true, count: COUNT },
  HR: { senior: true, del: true, unmatched: false, count: COUNT },
  SENIOR: { senior: false, del: false, unmatched: false, count: SENIOR_COUNT },
  SENIOR_TEAMLESS: { senior: false, del: false, unmatched: false, count: SENIOR_COUNT },
}
const FORBID = {
  ADMIN: [],
  HR: ['unmatched'],
  SENIOR: ['unmatched', 'seniorAll', 'profile', 'delete', 'kSenior'],
  SENIOR_TEAMLESS: ['unmatched', 'seniorAll', 'profile', 'delete', 'kSenior', 'add'],
}

const I_CSS = `
.iv{display:grid;grid-template-columns:40px minmax(0,1fr) 96px 44px;column-gap:12px;row-gap:2px;align-items:start;min-height:64px;padding:10px 4px 10px 16px;position:relative}
.iv::after{content:'';position:absolute;left:68px;right:0;bottom:0;height:1px;background:var(--separator)}
.iv>.th{grid-column:1;grid-row:1 / span 2;width:40px;height:40px;border-radius:10px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;font-size:15px;font-weight:600}
.iv>.tt{grid-column:2;grid-row:1;font-size:16px;line-height:22px;font-weight:500;overflow-wrap:anywhere;min-width:0;color:inherit;text-decoration:none}
.iv>a.tt::before{content:'';position:absolute;inset:0}
.iv>.dt{grid-column:3;grid-row:1;font-size:14px;line-height:22px;color:var(--muted-fg);white-space:nowrap;font-variant-numeric:tabular-nums;text-align:right}
.iv>.l2{grid-column:2 / 4;grid-row:2;display:flex;gap:12px;align-items:flex-start;min-width:0;font-size:13px;line-height:18px;color:var(--muted-fg)}
.iv .who{flex:1;display:flex;flex-wrap:wrap;column-gap:12px;min-width:0}
.iv .who>*{overflow-wrap:anywhere}
.iv .cl{flex:none;margin-left:auto;display:inline-flex;align-items:center;gap:4px;color:var(--primary)}
.iv>.act{grid-column:4;grid-row:1 / span 2;align-self:center;position:relative;z-index:1}
.iv.rec{grid-template-columns:40px minmax(0,1fr);padding-right:16px}
.iv.rec>.dt{display:none}
.iv.rec>.l2{grid-column:2;flex-direction:column;gap:2px}
.iv.rec>.go{grid-column:2;grid-row:3;justify-self:start;margin-top:8px;position:relative;z-index:1}
.narrow .iv{padding-left:12px;column-gap:10px;grid-template-columns:36px minmax(0,1fr) 88px 44px}
.narrow .iv.rec{grid-template-columns:36px minmax(0,1fr)}
.narrow .iv>.th{width:36px;height:36px}
.narrow .iv::after{left:58px}
.sk{display:inline-block}
.fscroll{display:flex;gap:8px;padding:4px 16px 10px;overflow-x:auto;scrollbar-width:none}
.chip{display:inline-flex;align-items:center;gap:6px;height:44px;padding:0 14px;border-radius:22px;font-size:15px;font-weight:500;white-space:nowrap;flex:none;background:var(--surface);color:var(--fg);border:1px solid var(--border)}
.chip.on{background:var(--yellow-subtle);border-color:oklch(0.32 0.06 85)}
.chip .n{color:var(--muted-fg);font-variant-numeric:tabular-nums;font-weight:400}
.sec{padding:16px 20px 4px}
dl[data-keytrack]{margin:0}
dl[data-keytrack]>.kv{display:grid;grid-template-columns:120px minmax(0,1fr);column-gap:16px;padding:10px 0;font-size:15px;line-height:20px;border-bottom:1px solid var(--separator)}
dl[data-keytrack]>.kv>dt{color:var(--muted-fg)}
dl[data-keytrack]>.kv>dd{margin:0;overflow-wrap:anywhere}
.clamp{max-height:66px;overflow:hidden;-webkit-mask-image:linear-gradient(to bottom,#000 55%,transparent);mask-image:linear-gradient(to bottom,#000 55%,transparent);font-size:15px;line-height:22px;margin:4px 0 0}
.panelhead{display:flex;align-items:center;gap:8px;height:56px;padding:0 8px 0 20px;border-bottom:1px solid var(--border);flex:none}
.ivboard{display:flex;gap:12px;overflow-x:auto;min-height:0;flex:1;align-items:flex-start;padding-bottom:8px}
.colm{flex:none;width:236px;display:flex;flex-direction:column;gap:8px;border-radius:var(--r-xl);background:var(--card);border:1px solid var(--border);padding:10px}
.colm>.hd{display:flex;align-items:center;gap:8px;height:28px;padding:0 4px;font-size:13px;font-weight:600}
.colm>.hd .n{color:var(--muted-fg);font-weight:400;font-variant-numeric:tabular-nums}
.kc{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:10px;background:var(--surface);border:1px solid var(--border);position:relative}
.kc>a{font-size:14px;line-height:20px;font-weight:500;color:inherit;text-decoration:none;overflow-wrap:anywhere}
.kc>a::before{content:'';position:absolute;inset:0}
.kc .m{display:flex;flex-wrap:wrap;column-gap:10px;font-size:12px;line-height:17px;color:var(--muted-fg)}
.kc .m>*{overflow-wrap:anywhere}
.kc[aria-current=true]{box-shadow:inset 2px 0 0 var(--primary);background:var(--raised)}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.fld{display:flex;flex-direction:column;gap:6px;padding:0 20px}
.fld>label{font-size:13px;font-weight:500;color:var(--muted-fg)}
.fld .slot{min-height:18px}
`

const initial = (s) => s[0]
const btn = (k, cls = 'secondary', ic = '', h = 44, extra = '') =>
  `<button type="button" class="btn ${cls}" style="min-height:${h}px;${extra}">${ic ? icon(ic, { size: 18 }) : ''}${c(k)}</button>`
const stateBlock = ({ ic, tone = 'var(--muted-fg)', title, text, action = '', alert = false }) =>
  `<div ${alert ? 'role="alert"' : ''} class="col" style="align-items:center;text-align:center;gap:6px;padding:48px 32px 24px">
  <span style="width:52px;height:52px;border-radius:16px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 24 })}</span>
  ${c(title, 'div', 'class="t-head" style="margin-top:10px"')}${text ? c(text, 'div', 'class="t-foot muted" style="max-width:320px"') : ''}${action ? `<div style="margin-top:14px">${action}</div>` : ''}</div>`

// ---------- Rows (phone / tablet) ----------
function ivRow(x, role) {
  const who = `${ROLE[role].senior ? fx(x.senior) : ''}${fx(`HR ${x.hr}`)}`
  const call = x.callUrl ? `<span class="cl">${icon('video', { size: 14 })}${c('call')}</span>` : ''
  return `<div class="iv" data-trow><span class="th" aria-hidden="true">${fx(initial(x.company))}</span><a class="tt" data-hit="44" href="#detail">${fx(x.company)}</a><span class="dt">${fx(x.date)}</span><span class="l2"><span class="who">${who}</span>${call}</span><button type="button" class="iconbtn act" aria-haspopup="menu" aria-label="${S.actions[0]}: ${x.company}">${icon('ellipsis', { size: 20 })}</button></div>`
}
const skRow = (i) =>
  `<div class="iv" data-trow aria-hidden="true"><span class="th sk" style="border:0"></span><span class="tt"><span class="sk" style="width:${[150, 120, 170][i % 3]}px;height:14px"></span></span><span class="dt"><span class="sk" style="width:70px;height:12px"></span></span><span class="l2"><span class="who"><span class="sk" style="width:160px;height:10px"></span></span></span><span class="act" style="width:44px;height:44px"></span></div>`
function stageChips(role, on = 'TECH_INTERVIEW') {
  const n = ROLE[role].count
  return `<div class="fscroll" role="radiogroup" aria-label="${S.stageLabel[0]}">${STAGES.map((k) => `<span class="chip${k === on ? ' on' : ''}" role="radio" aria-checked="${k === on}">${c(k)}${fx(n[k], 'class="n"')}</span>`).join('')}</div>`
}
function toolbar(role) {
  if (!ROLE[role].senior && !ROLE[role].unmatched) return ''
  return `<div class="fscroll" style="padding-top:0">${ROLE[role].senior ? `<span class="chip" role="button" aria-haspopup="listbox">${icon('user', { size: 16 })}${c('seniorAll')}${icon('chevron-down', { size: 15 })}</span>` : ''}${ROLE[role].unmatched ? `<a class="chip" href="#unmatched" style="text-decoration:none">${icon('mic', { size: 16 })}${c('unmatched')}${fx('3', 'class="n"')}</a>` : ''}</div>`
}
function listBody(state, role) {
  if (role === 'SENIOR_TEAMLESS')
    return stateBlock({
      ic: 'users',
      title: 'noTeamTitle',
      text: 'noTeamText',
      action: btn('noTeamAction', 'secondary', 'plus'),
    })
  const head = `${toolbar(role)}${stageChips(role, state === 'empty' ? 'FINAL_INTERVIEW' : 'TECH_INTERVIEW')}`
  const rows = role === 'SENIOR' ? ROWS.filter((x) => x.senior === 'Андрій Кравчук') : ROWS
  switch (state) {
    case 'loading':
      return `${head}<div role="status" aria-label="${S.loading[0]}">${[0, 1, 2, 3].map(skRow).join('')}</div>`
    case 'empty':
      return `${head.replace(`${fx(1, 'class="n"')}`, fx(0, 'class="n"'))}${stateBlock({ ic: 'calendar-x', title: 'emptyTitle', text: 'emptyText' })}`
    case 'error':
      return `${head}${stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: btn('retry', 'secondary', 'rotate-cw'), alert: true })}`
    default:
      return `${head}<div data-list>${rows.map((x) => ivRow(x, role)).join('')}</div>`
  }
}

// ---------- Unmatched (ADMIN) ----------
function recRow(x, touch = true) {
  const match = x.match
    ? `<span class="row" style="gap:6px;flex-wrap:wrap"><span class="pill warn" style="height:20px;line-height:18px;font-size:12px;padding:0 6px;border-radius:6px">${c('maybe')}</span>${fx(x.match)}</span>`
    : `<span class="pill" style="height:20px;line-height:18px;font-size:12px;padding:0 6px;border-radius:6px;width:fit-content">${c('noMatch')}</span>`
  return `<div class="iv rec" data-trow><span class="th" aria-hidden="true" style="color:var(--muted-fg)">${icon('mic', { size: 18 })}</span><span class="tt">${fx(x.title)}</span><span class="dt"></span><span class="l2">${fx(x.date, 'class="num"')}<span class="row" style="gap:12px;flex-wrap:wrap">${c(x.tr)}${c(x.an)}</span>${match}</span><button type="button" class="btn secondary go" style="min-height:${touch ? 44 : 32}px;padding:0 12px">${c('link')}</button></div>`
}
function unmatchedBody(state, touch = true, desk = false) {
  const lead = c(
    'unLead',
    'p',
    `class="t-foot muted" style="margin:0;padding:${desk ? '0' : '0 20px 12px'};max-width:560px"`,
  )
  if (state === 'empty')
    return `${lead}${stateBlock({ ic: 'mic-off', title: 'unEmptyTitle', text: 'unEmptyText' })}`
  return `${lead}<div data-list>${RECS.map((x) => recRow(x, touch)).join('')}</div>`
}

// ---------- Detail ----------
const kv = (k, v) => `<div class="kv">${c(k, 'dt')}<dd>${v}</dd></div>`
const secHead = (k) => c(k, 'h3', 'class="t-over" style="margin:0 0 4px;font-size:12px"')
function detailBody(role, touch) {
  const h = touch ? 44 : 36
  return `<div style="padding:4px 20px 0">${fx(DETAIL.company, 'role="heading" aria-level="2" class="t-head" style="display:block;overflow-wrap:anywhere"')}</div>
  <div class="row" style="gap:8px;padding:12px 20px 0">${btn('join', 'primary', 'video', h, 'flex:1;padding:0 8px')}${btn('edit', 'secondary', 'pencil', h, 'flex:none;padding:0 14px')}</div>
  <div class="sec" style="padding-top:8px"><dl data-keytrack>${kv('kStage', `<button type="button" class="row" aria-haspopup="dialog" style="gap:6px;min-height:${touch ? 44 : 24}px;margin:${touch ? '-12px 0' : '0'};padding:0;border:0;background:none;color:var(--fg);font:inherit">${c('TECH_INTERVIEW')}${icon('chevron-down', { size: 16 })}</button>`)}${ROLE[role].senior ? kv('kSenior', fx(DETAIL.senior)) : ''}${kv('kHr', fx(DETAIL.hr))}${kv('kVacancy', `<a href="#vacancy" style="color:var(--primary);text-decoration:none;display:inline-flex;align-items:center;min-height:${touch ? 44 : 24}px;margin:${touch ? '-12px 0' : '0'}">${c('openVacancy')}</a>`)}${kv('kDomain', fx('FinTech'))}${kv('kStack', fx('Go, Kafka, PostgreSQL'))}${kv('kPay', fx('ФОП'))}${kv('kTeam', fx('12'))}${kv('kCreated', fx('14.11.2026', 'class="num"'))}</dl></div>
  <div class="sec">${secHead('notesSenior')}<p class="clamp">${fx('Попросили розповісти про ідемпотентність платежів і розібрати один інцидент. Наступний крок: лайв-кодинг на 60 хвилин, Go.')}</p><button type="button" class="btn ghost" style="padding:0;min-height:${h}px;color:var(--primary)">${c('readMore')}</button></div>`
}
const detailFoot = (role, touch) =>
  ROLE[role].del
    ? `<div style="padding:8px 20px 12px;border-top:1px solid var(--border);flex:none">${btn('delete', 'ghost', 'trash-2', touch ? 44 : 36, 'color:var(--destructive);width:100%')}</div>`
    : ''

// ---------- Overlays ----------
const scrim = '<div class="scrim" style="z-index:70"></div>'
const panelW = (w) => (w < 1024 ? 400 : w < 1440 ? 420 : 480)
function sheet(w, { label, bar, lead = 'close', inner, foot = '', top = 54 }) {
  return `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${label}" style="top:${w <= 320 ? 20 : top}px;display:flex;flex-direction:column">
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
const moveList = (touch) =>
  `<div role="radiogroup" aria-label="${S.moveTitle[0]}" class="col" style="padding:0 12px">${STAGES.map((k) => `<span role="radio" aria-checked="${k === 'TECH_INTERVIEW'}" class="row" style="min-height:${touch ? 44 : 32}px;gap:12px;padding:0 8px;border-bottom:1px solid var(--separator);font-size:${touch ? 16 : 14}px">${c(k, 'span', 'class="grow"')}${k === 'TECH_INTERVIEW' ? `${c('current', 'span', 'class="t-foot muted"')}<span style="color:var(--primary)">${icon('check', { size: 18 })}</span>` : ''}</span>`).join('')}</div>`
const floatBox = (pos, inner, h = 52) =>
  `<div data-ov data-float class="row" style="position:absolute;z-index:80;gap:10px;min-height:${h}px;padding:4px 4px 4px 12px;border-radius:14px;background:oklch(0.2 0.006 85);border:1px solid oklch(0.28 0.006 85);box-shadow:0 10px 30px oklch(0 0 0 / 0.5);font-size:14px;line-height:18px;${pos}">${inner}</div>`
const undoToast = (pos, b = 44) =>
  floatBox(
    pos,
    `<span style="color:var(--positive);flex:none">${icon('arrow-right-left', { size: 18 })}</span><span class="grow col" style="min-width:0" role="status">${c('movedToast')}${fx(ROWS[4].company, 'class="t-foot muted"')}</span><button type="button" class="btn ghost" style="color:var(--primary);min-height:${b}px;padding:0 10px">${c('cancel')}</button><i style="position:absolute;left:0;bottom:0;height:2px;width:62%;background:var(--primary);opacity:0.7"></i>`,
  )
function alertBox(w, { label, title, text, grid, yes, no, danger }) {
  const touch = w < 1024
  const h = touch ? 44 : 36
  const body = `${c(title, 'div', 'class="t-head" style="padding:0 20px"')}${c(text, 'div', 'class="t-foot muted" style="padding:4px 20px 0"')}<dl data-keytrack style="padding:8px 20px">${grid}</dl>`
  if (w < 640)
    return `<div class="scrim"></div><div class="sheet" data-ov role="alertdialog" aria-modal="true" aria-label="${label}" style="display:flex;flex-direction:column;padding-top:20px">${body}<div class="col" style="gap:8px;padding:8px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn ${danger ? 'secondary' : 'primary'}" ${danger ? 'style="color:var(--destructive)"' : ''}>${c(yes)}</button><button type="button" class="btn secondary" style="font-weight:700">${c(no)}</button></div></div>`
  return `${scrim}<div data-ov role="alertdialog" aria-modal="true" aria-label="${label}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${body}<div class="row" style="gap:8px;padding:8px 20px 0;justify-content:flex-end">${btn(no, 'secondary', '', h)}${btn(yes, danger ? 'secondary' : 'primary', '', h, danger ? 'color:var(--destructive)' : '')}</div></div>`
}
const fld = (k, inner, opt = false) =>
  `<div class="fld"><label>${c(k)}${opt ? ` ${c('optional', 'span', 'style="font-weight:400"')}` : ''}</label>${inner}<div class="slot"></div></div>`
const pickBtn = (inner) =>
  `<button type="button" class="input" aria-haspopup="listbox"><span class="grow" style="text-align:left">${inner}</span>${icon('chevron-down', { size: 18 })}</button>`
const formBody = (role) =>
  `<div class="col" style="gap:2px;padding-top:8px">${fld('fCompany', `<div class="input" role="textbox">${c('fCompanyPh', 'span', 'class="muted"')}</div>`)}${fld('fVacancy', `<div class="input" role="textbox">${fx('https://', 'class="muted"')}</div>`, true)}${ROLE[role].senior ? fld('fSenior', pickBtn(fx('Андрій Кравчук'))) : ''}${fld('fStage', pickBtn(c('SUBMITTED')))}</div>`

function overlayFor(ov, w, role) {
  const touch = w < 1024
  const modal = w < 1440
  const isPhone = w < 640
  const side = (p) => (modal || touch ? { overlay: scrim + p } : { side: p })
  if (ov === 'detail') {
    if (isPhone)
      return {
        overlay: sheet(w, {
          label: DETAIL.company,
          bar: 'detailBar',
          inner: detailBody(role, true),
          foot: detailFoot(role, true),
        }),
        sel: 0,
      }
    return {
      ...side(
        panel(w, {
          label: DETAIL.company,
          head: c('detailBar', 'div', 'class="grow t-head"'),
          inner: detailBody(role, touch),
          foot: detailFoot(role, touch),
          modal,
        }),
      ),
      sel: 0,
    }
  }
  if (ov === 'create') {
    const foot = (h, full) =>
      `<div class="row" style="gap:8px;padding:12px 20px;${full ? '' : 'border-top:1px solid var(--border);justify-content:flex-end'}">${full ? '' : btn('cancel', 'secondary', '', h)}${btn('create', 'primary', '', h, full ? 'width:100%' : '')}</div>`
    if (isPhone)
      return {
        overlay: sheet(w, {
          label: S.formTitle[0],
          bar: 'formTitle',
          lead: 'cancel',
          inner: formBody(role),
          foot: foot(48, true),
        }),
      }
    return side(
      panel(w, {
        label: S.formTitle[0],
        head: c('formTitle', 'div', 'class="grow t-head"'),
        inner: formBody(role),
        foot: foot(touch ? 44 : 36, false),
        modal,
      }),
    )
  }
  if (ov === 'move') {
    const inner = `${c('moveTitle', 'div', 'class="t-head" style="padding:0 20px 4px"')}${fx(ROWS[4].company, 'class="t-foot muted" style="display:block;padding:0 20px 8px"')}${moveList(touch)}`
    if (isPhone)
      return {
        overlay: `<div class="scrim"></div><div class="sheet" data-ov role="dialog" aria-modal="true" aria-label="${S.moveTitle[0]}" style="display:flex;flex-direction:column;padding-top:20px">${inner}<div style="padding:12px 20px ${safeBottom(w) + 8}px"><button type="button" class="btn secondary" style="width:100%;font-weight:700">${c('cancel')}</button></div></div>`,
      }
    return {
      overlay: `${scrim}<div data-ov role="dialog" aria-modal="true" aria-label="${S.moveTitle[0]}" style="position:absolute;z-index:80;left:50%;top:50%;transform:translate(-50%,-50%);width:380px;padding:20px 0 16px;border-radius:16px;background:var(--popover);border:1px solid var(--border)">${inner}<div class="row" style="padding:12px 20px 0;justify-content:flex-end">${btn('cancel', 'secondary', '', touch ? 44 : 36)}</div></div>`,
    }
  }
  if (ov === 'undo') {
    const pos = isPhone
      ? `left:12px;right:12px;bottom:${TABBAR_H + safeBottom(w) + 16}px`
      : `right:24px;bottom:24px;width:${touch ? 360 : 400}px`
    return { overlay: undoToast(pos, touch ? 44 : 32) }
  }
  if (ov === 'hired-confirm')
    return {
      overlay: alertBox(w, {
        label: S.hcTitle[0],
        title: 'hcTitle',
        text: 'hcText',
        grid: `${kv('kCompany', fx('Atlas Freight'))}${kv('kSenior', fx('Андрій Кравчук'))}${kv('kStage', c('HIRED'))}`,
        yes: 'hcYes',
        no: 'cancel',
      }),
    }
  if (ov === 'hired')
    return {
      overlay: alertBox(w, {
        label: S.hiredTitle[0],
        title: 'hiredTitle',
        text: 'hiredText',
        grid: `${kv('kCompany', fx('Atlas Freight'))}${kv('kSenior', fx('Андрій Кравчук'))}${kv('kStage', c('HIRED'))}`,
        yes: 'hiredYes',
        no: 'hiredNo',
      }),
    }
  if (ov === 'delete')
    return {
      overlay: alertBox(w, {
        label: S.delTitle[0],
        title: 'delTitle',
        text: 'delText',
        grid: `${kv('kCompany', fx(DETAIL.company))}${kv('kSenior', fx(DETAIL.senior))}${kv('kStage', c(DETAIL.stage))}`,
        yes: 'deleteShort',
        no: 'cancel',
        danger: true,
      }),
    }
  return {}
}

// ---------- Phone ----------
const addFab = (w) =>
  `<button type="button" class="fab" aria-label="${S.add[0]}" style="bottom:${TABBAR_H + safeBottom(w) + 16}px">${icon('plus', { size: 26, stroke: 2.4 })}</button>`
function phoneList(w, h, role, state, overlay) {
  const html = tabScreen({
    w,
    h,
    role,
    active: '/interviews',
    title: S.title[0],
    body: `<div data-screen>${listBody(state, role)}</div>`,
    overlay: overlay + (role === 'SENIOR_TEAMLESS' ? '' : addFab(w)),
    showFab: false,
    search: false,
  })
  return html.replace(
    /<div class="t-large">([^<]*)<\/div>/,
    '<h1 class="t-large" style="margin:0">$1</h1>',
  )
}
function phoneUnmatched(w, h, role, state, overlay) {
  const inner = `${topBar({ back: true, title: S.unTitle[0], search: false })}<div class="content"><div data-screen>${c('unTitle', 'h1', 'class="sr"')}${unmatchedBody(state)}</div><div style="height:${TABBAR_H + safeBottom(w) + 24}px"></div></div>${tabBar(role, '/interviews', { w })}`
  return phone({ w, h, inner, overlay })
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
  const item = (d, on, label, ic) =>
    `<div class="col" ${on ? 'aria-current="page"' : ''} style="align-items:center;gap:4px;width:68px;padding:8px 0;border-radius:14px;${on ? 'background:var(--raised)' : ''};color:${on ? 'var(--fg)' : 'var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(ic, { size: 24, stroke: on ? 2.1 : 1.75 })}</span><span style="font-size:11px;line-height:13px;font-weight:500;text-align:center;max-width:66px">${label}</span></div>`
  return `<nav aria-label="Основна навігація" class="col" style="width:80px;flex:none;align-items:center;gap:2px;padding:12px 0 20px;border-right:1px solid var(--border);background:oklch(0.095 0.002 85)">
  ${brandMark(36)}<div style="height:10px"></div>
  <div aria-label="${S.add[0]}" role="button" style="width:52px;height:52px;border-radius:16px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;margin-bottom:10px">${icon('plus', { size: 24, stroke: 2.4 })}</div>
  ${shown.map((d) => item(d, d === '/interviews', DEST[d].label, DEST[d].icon)).join('')}${item('more', false, 'Ще', 'ellipsis')}
  <div style="flex:1"></div></nav>`
}
function tabletFrame(w, h, { role, view, state, overlay }) {
  const un = view === 'unmatched'
  const head = un
    ? `<div class="row" style="height:56px;padding:0 8px 0 4px;flex:none"><button type="button" class="iconbtn" aria-label="${S.back[0]}">${icon('chevron-left', { size: 26, stroke: 2 })}</button><h1 class="grow t-title" style="margin:0;font-size:20px">${S.unTitle[0]}</h1><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>`
    : `<div class="row" style="height:56px;padding:0 8px 0 16px;flex:none"><h1 class="grow t-title" style="margin:0">${S.title[0]}</h1><span class="iconbtn" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 22 })}<i class="dot"></i></span></div>`
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(role, h)}
  <section aria-label="${S.title[0]}" class="col grow" style="min-width:0">${head}
  <div data-screen style="flex:1;min-height:0;overflow:hidden;max-width:640px">${un ? unmatchedBody(state) : listBody(state, role)}</div></section>${overlay}</div>
  <div class="homebar" style="width:180px"></div></div>`
}

// ---------- Desktop: the board ----------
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
            const on = d === '/interviews'
            return `<div class="row" ${on ? 'aria-current="page"' : ''} style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:${on ? 600 : 500};${on ? 'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary)' : 'color:var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(DEST[d].icon, { size: 17 })}</span><span class="grow">${DEST[d].label}</span></div>`
          })
          .join('')}`,
    )
    .join('')}<div style="flex:1"></div></nav>`
}
function kcard(x, role, sel = false) {
  return `<div class="kc" ${sel ? 'aria-current="true"' : ''}><a href="#detail" data-hit="44">${fx(x.company)}</a><span class="m">${ROLE[role].senior ? fx(x.senior) : ''}${fx(`HR ${x.hr}`)}</span><span class="m">${fx(x.date, 'class="num"')}${x.callUrl ? `<span class="row" style="gap:4px;color:var(--primary)">${icon('video', { size: 12 })}${c('call')}</span>` : ''}</span></div>`
}
const skCard = () =>
  `<div class="kc" aria-hidden="true"><span class="sk" style="width:140px;height:12px"></span><span class="sk" style="width:180px;height:10px"></span><span class="sk" style="width:60px;height:10px"></span></div>`
function board(role, state, sel) {
  const n = ROLE[role].count
  const cards = (k) => {
    if (state === 'loading') return [0, 1].map(skCard).join('')
    const list =
      role === 'SENIOR' ? BOARD[k].filter((x) => x.senior === 'Андрій Кравчук') : BOARD[k]
    return list.map((x, i) => kcard(x, role, sel && k === 'TECH_INTERVIEW' && i === 0)).join('')
  }
  return `<div class="ivboard" role="list" aria-label="${S.title[0]}" ${state === 'loading' ? `aria-busy="true"` : ''}>${STAGES.map((k) => `<section class="colm" role="listitem" aria-label="${S[k][0]}"><div class="hd">${c(k)}${fx(state === 'loading' ? '' : n[k], 'class="n"')}<span class="grow"></span></div>${cards(k)}</section>`).join('')}</div>`
}
function deskToolbar(role) {
  const r = ROLE[role]
  const b = (inner, extra = '') =>
    `<button type="button" class="row" ${extra} style="gap:6px;height:32px;padding:0 10px;border-radius:8px;font-size:13px;white-space:nowrap;background:none;border:1px solid var(--input-border);color:var(--muted-fg)">${inner}</button>`
  if (!r.senior && !r.unmatched) return ''
  return `<div class="row" style="gap:8px;flex:none">${r.senior ? `${b(`${icon('user', { size: 14 })}${c('seniorAll')}${icon('chevron-down', { size: 13 })}`, 'aria-haspopup="listbox"')}<a href="#profile" class="row" style="gap:6px;height:32px;padding:0 10px;font-size:13px;color:var(--muted-fg);text-decoration:none">${icon('id-card', { size: 14 })}${c('profile')}</a>` : ''}<span class="grow"></span>${r.unmatched ? `<a href="#unmatched" class="row" style="gap:6px;height:32px;padding:0 10px;border-radius:8px;font-size:13px;color:var(--fg);text-decoration:none;border:1px solid var(--input-border)">${icon('mic', { size: 14 })}${c('unmatched')}${fx('3', 'class="muted num"')}</a>` : ''}</div>`
}
const card = (inner) =>
  `<div class="grow" style="min-height:0;overflow:hidden;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)">${inner}</div>`
function deskBody(view, state, role, sel) {
  if (view === 'unmatched')
    return `${unmatchedBody(state, false, true).replace('<div data-list>', `<div class="grow" style="min-height:0;overflow:hidden;border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card)"><div data-list>`)}${state === 'empty' ? '' : '</div>'}`
  if (role === 'SENIOR_TEAMLESS')
    return card(
      stateBlock({
        ic: 'users',
        title: 'noTeamTitle',
        text: 'noTeamText',
        action: btn('noTeamAction', 'secondary', 'plus', 36),
      }),
    )
  if (state === 'error')
    return `${deskToolbar(role)}${card(stateBlock({ ic: 'cloud-alert', tone: 'var(--destructive)', title: 'errorTitle', text: 'errorText', action: btn('retry', 'secondary', 'rotate-cw', 36), alert: true }))}`
  return `${deskToolbar(role)}${board(role, state, sel)}`
}
function desktopFrame(w, h, { role, view, state, overlay = '', side = '', sel = false }) {
  const un = view === 'unmatched'
  const crumbs = un
    ? `<span class="muted">Робота</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><a href="#list" style="color:var(--muted-fg);text-decoration:none;display:inline-flex;align-items:center;min-height:24px">${c('back')}</a><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${S.unTitle[0]}</h1>`
    : `<span class="muted">Робота</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${S.title[0]}</h1>`
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar(role)}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)">
    <div class="grow row" style="gap:8px;font-size:14px">${crumbs}</div>
    <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="Сповіщення, 2 нові">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button>
    ${role === 'SENIOR_TEAMLESS' ? '' : `<button type="button" class="btn primary" style="min-height:36px;font-size:14px;padding:0 14px;border-radius:9px">${icon('plus', { size: 16, stroke: 2.4 })}${c('add')}</button>`}</header>
  <div class="row grow" style="min-height:0;align-items:stretch"><div class="col grow" data-screen style="min-width:0;min-height:0;padding:20px 24px 24px;gap:14px">${deskBody(view, state, role, sel)}</div>${side}</div></main>${overlay}</div>`
}

// ---------- Frame matrix ----------
const SIZES = [
  [320, 568],
  [375, 812],
  [768, 1024],
  [1024, 768],
  [1440, 900],
]
const wrap = (html, w) => page(`<style>${I_CSS}</style>${html}`, { width: w })
function frameFor(base, w, h, { role = 'ADMIN', view = 'list', state = 'list', ov = '' } = {}) {
  const o = overlayFor(ov, w, role)
  let html
  if (w < 640)
    html =
      view === 'unmatched'
        ? phoneUnmatched(w, h, role, state, o.overlay ?? '')
        : phoneList(w, h, role, state, o.overlay ?? '')
  else if (w < 1024) html = tabletFrame(w, h, { role, view, state, overlay: o.overlay ?? '' })
  else
    html = desktopFrame(w, h, {
      role,
      view,
      state,
      overlay: o.overlay ?? '',
      side: o.side ?? '',
      sel: o.sel === 0,
    })
  if (w < 1024 && o.sel === 0)
    html = html.replace(
      '<div class="iv" data-trow>',
      '<div class="iv" data-trow aria-current="true" style="background:var(--raised);box-shadow:inset 2px 0 0 var(--primary)">',
    )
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
  ['empty-stage', { state: 'empty' }],
  ['error', { state: 'error' }],
  ['detail', { ov: 'detail' }],
  ['create', { ov: 'create' }],
  ['move', { ov: 'move' }],
  ['move-undo', { ov: 'undo' }],
  ['hired-confirm', { ov: 'hired-confirm' }],
  ['hired', { ov: 'hired' }],
  ['delete-confirm', { ov: 'delete' }],
  ['hr', { role: 'HR' }],
  ['senior', { role: 'SENIOR' }],
  ['senior-detail', { role: 'SENIOR', ov: 'detail' }],
  ['senior-no-team', { role: 'SENIOR_TEAMLESS' }],
  ['unmatched', { view: 'unmatched' }],
  ['unmatched-empty', { view: 'unmatched', state: 'empty' }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
