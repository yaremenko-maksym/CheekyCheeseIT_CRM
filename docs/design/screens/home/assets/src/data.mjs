// Home (Task 4.2) fixtures. Every name, project and amount is invented; exactly two company partners
// (Віктор Кравець, Олена Шевчук). Each block maps to a query the legacy dashboards already make (spec §2.3).
import { icon } from '../../../_foundation/assets/src/base.mjs'

// ---------- Formatting (mirrors formatMoney: uk grouping, decimal comma, U+2212, CODE suffix) ----------
const nf = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const money = (v, code = 'USD', { sign = false } = {}) =>
  `${v < 0 ? '−' : sign && v > 0 ? '+' : ''}${nf.format(Math.abs(v)).replace(/\s/g, ' ')} ${code}`
const rules = new Intl.PluralRules('uk')
export const plural = (n, f) => f[rules.select(n)]

// ---------- GET /api/admin/summary (ADMIN) ----------
export const ADMIN_KPIS = [
  { k: 'activeProjects', label: 'Активних проєктів', v: 14, ic: 'briefcase' },
  { k: 'employees', label: 'Співробітників', v: 37, ic: 'users' },
  {
    k: 'projectsUnpaidThisMonth',
    label: 'Проєктів не оплачено цього місяця',
    v: 3,
    ic: 'calendar-clock',
  },
  { k: 'activeInterviews', label: 'Співбесід', v: 6, ic: 'clock' },
]
// activeTransactions: the rows that wait for the admin's money action. `act` = the legacy row button.
// t: title (counterparty), type: type label, proj: project, a: amount, st: status pill.
export const ADMIN_TX = [
  {
    t: 'Олексій Коваленко',
    type: 'Виплата сеньйору',
    proj: 'Альфа',
    a: 2400,
    st: 'Очікує розрахунку',
    act: 'Виплатити',
    ic: 'hand-coins',
    day: '03.12',
  },
  {
    t: 'Денис Мороз',
    type: 'Виплата',
    proj: 'Бета',
    a: 1850,
    st: 'Очікує оплати',
    act: 'Підтвердити оплату',
    ic: 'wallet',
    day: '02.12',
  },
  {
    t: 'Ігор Сидоренко',
    type: 'Зарплата',
    proj: 'Альфа',
    a: 1200,
    st: 'Очікує оплати',
    act: 'Виплатити',
    ic: 'banknote',
    day: '01.12',
  },
  {
    t: 'Марта Литвин',
    type: 'Зарплата',
    proj: 'Гамма',
    a: 950,
    st: 'Очікує оплати',
    act: 'Виплатити',
    ic: 'banknote',
    day: '01.12',
  },
]

// ---------- GET /api/finance/senior-summary + GET /api/transactions (SENIOR) ----------
export const SENIOR = {
  activeProjects: [
    { name: 'Альфа', company: 'Клієнт «Північ»', share: 20 },
    { name: 'Гамма', company: 'Клієнт «Обрій»', share: 15 },
  ],
  total: 18640, // seniorShareIncome.total
  thisMonth: 1320, // seniorShareIncome.thisMonth
  pendingPayouts: { count: 2, amount: 3150 },
  history: [
    // earningsStats.monthlyHistory, last 6 months
    ['лип', 1480],
    ['серп', 2210],
    ['вер', 1960],
    ['жовт', 2540],
    ['лист', 2050],
    ['груд', 1320],
  ],
  progress: { received: 1, total: 2 }, // earningsStats.companyIncomeProgress
  // CompanySharePayoutStrip: the company's share of VALIDATED incomes not yet in a payout request.
  companyShare: 960,
}
// InProgressPanel rows: SENIOR_INCOME PENDING | VALIDATED, PAYOUT PENDING_PAYMENT. Newest first.
export const SENIOR_ROWS = [
  {
    t: 'Альфа',
    type: 'Дохід сеньйора',
    a: 4800,
    st: 'Валідовано',
    act: 'Створити виплату',
    ic: 'arrow-down-left',
    day: '03.12',
  },
  {
    t: 'Виплата (USDT)',
    type: 'Виплата',
    a: 960,
    st: 'Очікує оплати',
    act: 'Оплатити',
    ic: 'wallet',
    day: '02.12',
    payout: true,
  },
  {
    t: 'Гамма',
    type: 'Дохід сеньйора',
    a: 3200,
    st: 'Очікує валідації',
    ic: 'arrow-down-left',
    day: '28.11',
  },
]
// GET /api/pending (usePendingItems), project approvals only. Self-hides when empty.
export const APPROVALS = [
  {
    project: 'Дельта',
    company: 'Клієнт «Схід»',
    proposer: 'Віктор Кравець',
    was: 15,
    share: 18,
    senior: 'Олексій Коваленко',
  },
]

// ---------- GET /api/interviews/hr-summary (HR) ----------
export const HR_KPIS = [
  { label: 'Відкриті співбесіди', sub: 'В активних стадіях', v: 9, ic: 'square-kanban' },
  { label: 'Найнято за місяць', sub: 'Перейшли в «Найнято»', v: 2, ic: 'user-check' },
  { label: 'Активні проєкти', sub: 'Проєкти сеньйорів команд', v: 11, ic: 'briefcase' },
]

// ---------- GET /api/finance/drop/me/summary + /api/projects/drop/me + /api/transactions (DROP) ----------
export const DROP = {
  projects: 3, // useDropProjects().length
  balance: 2740, // summary.balance
  sharePercent: 10, // summary.dropSharePercent
  obligation: { amount: 410, count: 2 }, // pendingObligationAmount / pendingObligationCount
  pendingIncomes: 2, // pendingIncomesCount
}
export const DROP_ROWS = [
  {
    t: 'Бета',
    type: 'Дохід дропа',
    a: 2100,
    st: 'Валідовано',
    act: 'Створити виплату',
    ic: 'arrow-down-left',
    day: '03.12',
  },
  {
    t: 'Виплата (USDT)',
    type: 'Виплата',
    a: 410,
    st: 'Очікує оплати',
    act: 'Оплатити',
    ic: 'wallet',
    day: '01.12',
    payout: true,
  },
  {
    t: 'Бета',
    type: 'Дохід дропа',
    a: 1650,
    st: 'Очікує валідації',
    ic: 'arrow-down-left',
    day: '29.11',
  },
]
export const DROP_APPROVALS = [
  {
    project: 'Епсилон',
    company: 'Клієнт «Захід»',
    proposer: 'Олена Шевчук',
    was: 8,
    share: 10,
    senior: 'Олексій Коваленко',
  },
]

/** Fixture arithmetic the frames rely on (asserts): counts match their lists, sums match their parts. */
export function assertFixtures() {
  const fail = []
  const eq = (a, b, why) => (a === b ? 0 : fail.push(`${why}: ${a} != ${b}`))
  eq(SENIOR.history.at(-1)[1], SENIOR.thisMonth, 'senior: last history month = thisMonth')
  eq(
    SENIOR.history.reduce((s, [, v]) => s + v, 0) <= SENIOR.total,
    true,
    'senior: 6-month sum <= total',
  )
  eq(SENIOR.activeProjects.length, 2, 'senior: active project count')
  eq(
    SENIOR_ROWS.filter((r) => r.st === 'Валідовано').length > 0,
    true,
    'senior: a VALIDATED row exists for the strip',
  )
  eq(SENIOR.pendingPayouts.count, 2, 'senior: pending payouts count')
  eq(
    DROP_ROWS.filter((r) => r.st === 'Очікує валідації').length + 1,
    DROP.pendingIncomes,
    'drop: pending incomes (one off-list)',
  )
  eq(
    DROP_ROWS.find((r) => r.payout).a <= DROP.obligation.amount,
    true,
    'drop: payout within obligation',
  )
  eq(new Set(ADMIN_TX.map((r) => r.t)).size, ADMIN_TX.length, 'admin: one row per person')
  if (fail.length) throw new Error(`fixtures do not add up:\n- ${fail.join('\n- ')}`)
  return 8
}

// ---------- Small shared elements ----------
export const card = (inner, style = '', label = '') =>
  `<section ${label ? `aria-label="${label}"` : ''} style="background:var(--card);border:1px solid var(--border);border-radius:var(--r-xl);${style}">${inner}</section>`
export const srOnly =
  'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap'
export const FIT_END = '<div data-fit-end style="height:0"></div>'
export const retry = ({ touch = true, disabled = false } = {}) =>
  `<span class="btn secondary ${touch ? '' : 'sm'} ${disabled ? 'dis' : ''}" role="button" ${disabled ? 'aria-disabled="true"' : ''}>${icon('rotate-cw', { size: touch ? 18 : 15 })}Повторити</span>`
export const CHIP = {
  ADMIN: { n: 'Віктор Кравець', i: 'ВК', role: 'Адміністратор' },
  SENIOR: { n: 'Олексій Коваленко', i: 'ОК', role: 'Сеньйор' },
  HR: { n: 'Оксана Бойко', i: 'ОБ', role: 'HR' },
  DROP: { n: 'Денис Мороз', i: 'ДМ', role: 'Дроп' },
}
export const CTA = {
  ADMIN: 'Нова транзакція',
  SENIOR: 'Нова транзакція',
  DROP: 'Нова транзакція',
  HR: 'Нова співбесіда',
}
