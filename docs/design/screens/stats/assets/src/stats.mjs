// Stats (Task 4.1) HTML prototypes on the foundation v2 tokens and helpers.
// Every name, amount and address below is invented: no real people, partners or finances.
// Only figures today's endpoints return are drawn: GET /finance/summary (totals, adminBalances, monthly),
// the company account (balance, wallet) and GET /finance/income-compliance. ADMIN only, as today.
import { icon, page, segmented } from '../../../_foundation/assets/src/base.mjs'
import { DEST, GROUPS, TABS, allowed } from '../../../_foundation/assets/src/nav.mjs'
import { tabScreen } from '../../../_foundation/assets/src/mobile.mjs'
import { brandMark } from '../../../_foundation/assets/src/tablet.mjs'

// ---------- Strings (key -> [uk, en]); every visible screen string comes from here ----------
export const strings = {
  title: ['Статистика', 'Statistics'],
  crumb: ['Гроші', 'Money'],
  allTime: ['За весь час', 'All time'],
  months: ['Місяці', 'Months'],
  kIncome: ['Загальний дохід', 'Total income'],
  kExpenses: ['Витрати', 'Expenses'],
  kSalaries: ['Зарплати', 'Salaries'],
  kNet: ['Чистий баланс', 'Net balance'],
  kLastIncome: ['Дохід за останній місяць', 'Income last month'],
  kLastProfit: ['Прибуток за останній місяць', 'Profit last month'],
  kAvg: ['Середній дохід на місяць', 'Average income per month'],
  kBest: ['Найкращий місяць', 'Best month'],
  avgSub: ['за 14 місяців', 'over 14 months'],
  marginSub: ['Маржа 33,2 %', 'Margin 33.2 %'],
  chartTitle: ['Чистий прибуток', 'Net profit'],
  periodLabel: ['Період графіка', 'Chart period'],
  modeLabel: ['Показник графіка', 'Chart metric'],
  p6: ['6 міс.', '6 mo'],
  p12: ['12 міс.', '12 mo'],
  pAll: ['Усі', 'All'],
  forPeriod12: ['за 12 місяців', 'over 12 months'],
  forPeriodAll: ['за 14 місяців', 'over 14 months'],
  hint: ['Торкніться стовпця, щоб побачити місяць', 'Tap a bar to see the month'],
  hintDesk: ['Клацніть стовпець, щоб побачити місяць', 'Click a bar to see the month'],
  unit: ['тис. USD', 'k USD'],
  lgProfit: ['Прибуток', 'Profit'],
  lgLoss: ['Збиток', 'Loss'],
  mNet: ['Чистий', 'Net'],
  mIncome: ['Дохід', 'Income'],
  mExpenses: ['Витрати', 'Expenses'],
  mSalaries: ['Зарплати', 'Salaries'],
  prevMonth: ['Попередній місяць', 'Previous month'],
  nextMonth: ['Наступний місяць', 'Next month'],
  company: ['Рахунок компанії в USDT', 'Company account in USDT'],
  noWallet: ['Гаманець не налаштовано', 'No wallet set up'],
  partners: ['Баланси партнерів', 'Partner balances'],
  total: ['Разом', 'Total'],
  settleTitle: ['Для вирівнювання', 'To even out'],
  sends: ['надсилає', 'sends'],
  receives: ['отримує', 'receives'],
  balanced: ['Баланси вирівняно', 'Balances are even'],
  balancedSub: ['Ніхто нікому не винен', 'Nobody owes anybody'],
  compliance: ['Контроль доходів', 'Income control'],
  cTotal: ['Зараховано доходів', 'Income counted'],
  cTotalSub: ['покриття 62 %', 'coverage 62 %'],
  cMonth: ['Листопад 2026', 'November 2026'],
  cDone: ['Закриті повністю', 'Fully closed'],
  cLag: ['Відстають', 'Behind'],
  cPending: ['На валідації', 'In validation'],
  colReceiver: ['Отримувач', 'Receiver'],
  colRole: ['Роль', 'Role'],
  colProjects: ['Проєкти', 'Projects'],
  colStatus: ['Статус', 'Status'],
  roleSenior: ['Сеньйор', 'Senior'],
  roleAdmin: ['Адмін', 'Admin'],
  roleDrop: ['Дроп', 'Drop'],
  stDone: ['Усі отримано', 'All received'],
  stAccrued: ['Нараховано', 'Accrued'],
  stPending: ['На валідації', 'In validation'],
  stNone: ['Немає доходів', 'No income'],
  stLag1: ['Бракує 1', '1 missing'],
  missingTitle: ['Проєкти без зарахованого доходу', 'Projects with no counted income'],
  pAccrued: ['Нараховано, очікує розрахунку', 'Accrued, awaiting settlement'],
  pPending: ['На валідації', 'In validation'],
  pNone: ['Немає доходу', 'No income'],
  expand: ['Показати проєкти', 'Show projects'],
  collapse: ['Сховати проєкти', 'Hide projects'],
  loading: ['Завантаження статистики', 'Loading statistics'],
  emptyTitle: ['Ще немає даних', 'No data yet'],
  emptyText: [
    'Графік і підсумки з’являться після першого оплаченого доходу.',
    'The chart and totals appear after the first paid income.',
  ],
  cEmpty: [
    'Немає активних проєктів, що отримують дохід, за листопад 2026.',
    'No active income-receiving projects for November 2026.',
  ],
  errorTitle: ['Не вдалося завантажити статистику', 'Could not load statistics'],
  errorText: [
    'Сервер не відповів. Нічого не змінено. Спробуйте ще раз.',
    'The server did not respond. Nothing changed. Try again.',
  ],
  cError: ['Не вдалося завантажити контроль доходів.', 'Could not load income control.'],
  retry: ['Повторити', 'Retry'],
  offline: [
    'Немає з’єднання. Показано останні завантажені дані.',
    'No connection. Showing the data loaded last.',
  ],
  notif: ['Сповіщення, 2 нові', 'Notifications, 2 new'],
}
const S = strings
// A mapped string: textContent equals the uk value exactly (strings.mjs checks it).
const c = (k, tag = 'span', attrs = '') => {
  if (!S[k]) throw new Error(`no string ${k}`)
  return `<${tag} data-copy="${k}" ${attrs}>${S[k][0]}</${tag}>`
}
const fx = (t, attrs = '') => `<span data-fixture ${attrs}>${t}</span>`

// ---------- Data (invented), shaped as FinanceSummaryDto.monthly ----------
const SHORT = [
  'жовт',
  'лист',
  'груд',
  'січ',
  'лют',
  'бер',
  'квіт',
  'трав',
  'черв',
  'лип',
  'серп',
  'вер',
  'жовт',
  'лист',
]
const LONG = [
  'Жовтень 2025',
  'Листопад 2025',
  'Грудень 2025',
  'Січень 2026',
  'Лютий 2026',
  'Березень 2026',
  'Квітень 2026',
  'Травень 2026',
  'Червень 2026',
  'Липень 2026',
  'Серпень 2026',
  'Вересень 2026',
  'Жовтень 2026',
  'Листопад 2026',
]
const INC = [
  14200, 15800, 13900, 16400, 17100, 18800, 16200, 19400, 12800, 17600, 20100, 18400, 21300, 19600,
]
const EXP = [4100, 4600, 4300, 5200, 4800, 5100, 4900, 5600, 6900, 5300, 5800, 5500, 6100, 5700]
const SAL = [6200, 6200, 6400, 6400, 6600, 6600, 6800, 6800, 7000, 7000, 7200, 7200, 7400, 7400]
const MONTHLY = INC.map((income, i) => ({
  short: SHORT[i],
  label: LONG[i],
  income,
  expenses: EXP[i],
  salaries: SAL[i],
  profit: income - EXP[i] - SAL[i],
}))
const sum = (rows, k) => rows.reduce((a, r) => a + r[k], 0)
// The headline figures are derived from the months and asserted, never typed (R1-23).
const TOT = {
  income: sum(MONTHLY, 'income'),
  expenses: sum(MONTHLY, 'expenses'),
  salaries: sum(MONTHLY, 'salaries'),
}
TOT.net = TOT.income - TOT.expenses - TOT.salaries
const LAST = MONTHLY.at(-1)
const BEST = MONTHLY.reduce((a, r) => (r.income > a.income ? r : a))
const margin = Math.round((LAST.profit / LAST.income) * 1000) / 10
if (
  `${margin}`.replace('.', ',') !== '33,2' ||
  BEST.label !== 'Жовтень 2026' ||
  TOT.net !== sum(MONTHLY, 'profit')
)
  throw new Error(`stats fixture drift: margin ${margin}, best ${BEST.label}`)
const money = (n, cur = 'USD') => {
  const [i, f] = Math.abs(n).toFixed(2).split('.')
  return `${n < 0 ? '−' : ''}${i.replace(/\B(?=(\d{3})+$)/g, ' ')},${f} ${cur}`
}
const signed = (n) => (n > 0 ? `+${money(n)}` : money(n))
const k1 = (n) => `${n < 0 ? '−' : '+'}${(Math.abs(n) / 1000).toFixed(1).replace('.', ',')}`

const PARTNERS = [
  { name: 'Віктор Кравець', ini: 'ВК', balance: 38450 },
  { name: 'Олена Шевчук', ini: 'ОШ', balance: 31950 },
]
const PART_TOTAL = PARTNERS[0].balance + PARTNERS[1].balance
const DEBT = Math.abs(PARTNERS[0].balance - PARTNERS[1].balance) / 2
const COMPANY = { balance: 12480.5, wallet: 'TQ7xMv3pR8nLd2YhW5kAe9cF1sJbGz4uTk' }

// Income control for the current month (IncomeComplianceOverviewDto).
const R = (name, ini, role, expected, submitted, st, missing = []) => ({
  name,
  ini,
  role,
  expected,
  submitted,
  st,
  missing,
})
const RECEIVERS = [
  R('Андрій Приклад', 'АП', 'roleSenior', 2, 0, 'stNone', [
    ['Альфа Сервіс', 'pNone'],
    ['Бета Лаб', 'pNone'],
  ]),
  R('Олена Шевчук', 'ОШ', 'roleAdmin', 2, 1, 'stLag1', [['Гамма Маркет', 'pNone']]),
  R('Олег Демо', 'ОД', 'roleSenior', 2, 1, 'stPending', [['Дельта Код', 'pPending']]),
  R('Ігор Сидоренко', 'ІС', 'roleDrop', 2, 1, 'stAccrued', [['Епсилон Плюс', 'pAccrued']]),
  R('Марта Демо', 'МД', 'roleSenior', 3, 3, 'stDone'),
  R('Віктор Кравець', 'ВК', 'roleAdmin', 2, 2, 'stDone'),
]
const CT = {
  expected: sum(RECEIVERS, 'expected'),
  submitted: sum(RECEIVERS, 'submitted'),
  done: RECEIVERS.filter((r) => r.st === 'stDone').length,
  lag: RECEIVERS.filter((r) => r.st !== 'stDone').length,
  pending: RECEIVERS.filter((r) => r.st === 'stPending').length,
}
if (Math.round((CT.submitted / CT.expected) * 100) !== 62) throw new Error('coverage drift')
const TONE = {
  stDone: 'ok',
  stAccrued: '',
  stPending: 'warn',
  stNone: 'err',
  stLag1: 'err',
  pAccrued: '',
  pPending: 'warn',
  pNone: 'err',
}

// ---------- CSS (screen-owned) ----------
const CSS = `
.sec{display:flex;flex-direction:column;gap:0}
.h2row{display:flex;align-items:center;gap:8px;height:24px;margin-bottom:8px}
.h2row h2{margin:0}
.kvrow{display:grid;grid-template-columns:minmax(0,1fr) 150px;column-gap:12px;align-items:start;min-height:48px;padding:12px 16px;position:relative}
.kvrow+.kvrow::before{content:'';position:absolute;left:16px;right:0;top:0;height:1px;background:var(--separator)}
.kvrow .v{font-size:16px;line-height:22px;font-weight:600;white-space:nowrap;text-align:right}
.tiles{display:grid;gap:12px}
.tile{display:flex;flex-direction:column;gap:6px;padding:14px 16px;background:var(--card);border:1px solid var(--border);border-radius:var(--r-xl);min-width:0}
.tile .v{font-size:22px;line-height:28px;font-weight:650;letter-spacing:-0.01em;white-space:nowrap}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--r-xl);min-width:0}
.box{border:1px solid var(--border);border-radius:var(--r-xl);background:var(--card);overflow:hidden}
.rcv{display:grid;grid-template-columns:36px minmax(0,1fr) 112px 44px;column-gap:12px;row-gap:2px;align-items:start;padding:10px 4px 10px 16px;position:relative}
.rcv+.rcv::before,.rcv+.miss::before{content:'';position:absolute;left:64px;right:0;top:0;height:1px;background:var(--separator)}
.rcv>.av{grid-column:1;grid-row:1 / span 2;width:36px;height:36px;display:grid;place-items:center}
.rcv>.nm{grid-column:2;grid-row:1;font-size:16px;line-height:22px;font-weight:500;overflow-wrap:anywhere}
.rcv>.pl{grid-column:3;grid-row:1;text-align:right;padding-top:1px}
.rcv>.mt{grid-column:2;grid-row:2;font-size:13px;line-height:18px;color:var(--muted-fg)}
.rcv>.ct{grid-column:3;grid-row:2;text-align:right;font-size:13px;line-height:18px;color:var(--muted-fg);white-space:nowrap}
.rcv>.tg{grid-column:4;grid-row:1 / span 2;align-self:center}
.miss{padding:4px 16px 12px 64px;position:relative}
.miss ul{list-style:none;margin:6px 0 0;padding:0;display:grid;grid-template-columns:minmax(0,1fr) max-content;column-gap:12px;row-gap:8px;font-size:14px;line-height:20px}
.pill.sm{min-height:20px;height:20px;line-height:18px;padding:0 7px;font-size:12px;border-radius:6px;white-space:nowrap}
.tbl{width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0}
.tbl th{font-size:12px;font-weight:600;color:var(--muted-fg);height:36px;padding:0 12px;border-bottom:1px solid var(--border);white-space:nowrap;text-align:left}
.tbl td{padding:8px 12px;border-bottom:1px solid var(--separator);overflow-wrap:anywhere;vertical-align:top;font-size:14px;line-height:22px}
.tbl tr:last-child td{border-bottom:0}
.bar{height:6px;border-radius:3px;background:var(--surface);overflow:hidden}
.bar>i{display:block;height:6px;border-radius:3px}
.mono{font-family:ui-monospace,'SF Mono',Menlo,monospace;font-size:13px;line-height:18px;overflow-wrap:anywhere;color:var(--muted-fg)}
.av{border-radius:50%;background:var(--yellow-subtle);color:var(--primary);font-size:13px;font-weight:600}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.skel :is([data-copy],[data-fixture],.v,.pill,.mono,.bar){color:transparent!important;background:linear-gradient(90deg,oklch(0.2 0 0),oklch(0.24 0 0),oklch(0.2 0 0))!important;border-color:transparent!important;border-radius:6px}
.skel svg{visibility:hidden}
`

// ---------- Blocks ----------
const h2 = (k, trail = '') =>
  `<div class="h2row">${c(k, 'h2', 'class="t-over grow"')}${trail}</div>`
const kvRow = (k, v, sub = '') =>
  `<div class="kvrow" data-trow><div>${c(k, 'div', 'class="t-body"')}${sub ? `<div class="t-foot muted">${sub}</div>` : ''}</div><span class="v num">${v}</span></div>`
const tile = (k, v, sub = '') =>
  `<div class="tile">${c(k, 'div', 'class="t-foot muted" style="min-height:18px"')}<div class="v num">${v}</div><div class="t-foot muted" style="min-height:18px">${sub}</div></div>`
function kpiGroup(title, items, cls) {
  const body =
    cls === 'phone'
      ? `<div class="box">${items.map(([k, v, s]) => kvRow(k, v, s)).join('')}</div>`
      : `<div class="tiles" style="grid-template-columns:repeat(${cls === 'tablet' ? 2 : 4},minmax(0,1fr))">${items.map(([k, v, s]) => tile(k, v, s)).join('')}</div>`
  return `<section class="sec" aria-label="${S[title][0]}">${h2(title)}${body}</section>`
}
const ALLTIME = (empty) => [
  ['kIncome', fx(money(empty ? 0 : TOT.income))],
  ['kExpenses', fx(money(empty ? 0 : TOT.expenses))],
  ['kSalaries', fx(money(empty ? 0 : TOT.salaries))],
  ['kNet', fx(money(empty ? 0 : TOT.net))],
]
// Owner 2026-12-05 (stats Q2): «Місяці» follows the chart period (client-side over the same months).
const MONTHS_KPI = (period = 1) => {
  const rows = period === 2 ? MONTHLY : MONTHLY.slice(-12)
  const best = rows.reduce((a, r) => (r.income > a.income ? r : a))
  const avg = Math.round((sum(rows, 'income') / rows.length) * 100) / 100
  return [
    ['kLastIncome', fx(money(LAST.income)), fx(LAST.label)],
    ['kLastProfit', fx(signed(LAST.profit)), c('marginSub')],
    ['kAvg', fx(money(avg)), c(period === 2 ? 'forPeriodAll' : 'forPeriod12')],
    ['kBest', fx(money(best.income)), fx(best.label)],
  ]
}

// Net-profit bars on CHART_THEME: --chart-1 for profit, hatched --chart-1 for a loss; a selected bar keeps
// full ink with a 2 px ring, the others dim to 45 % (foundation netBars, fed by this screen's months).
let svgId = 0
function bars(rows, W, H, { selected = -1, labelSize = 11, pad = 30, field = 'profit' } = {}) {
  const id = `h${svgId++}`
  rows = rows.map((r) => ({ ...r, profit: r[field] }))
  const max = field === 'income' ? 24 : 8,
    min = field === 'profit' ? -2 : 0,
    top = 18,
    bottom = H - 22
  const y = (v) => top + ((max - v / 1000) / (max - min)) * (bottom - top)
  const bw = (W - pad - 4) / rows.length
  const grid = [max, max / 2, 0]
    .map(
      (g) =>
        `<line x1="${pad}" x2="${W - 4}" y1="${y(g * 1000)}" y2="${y(g * 1000)}" stroke="var(--chart-grid)" ${g ? 'stroke-dasharray="2 4"' : ''}/><text x="${pad - 6}" y="${y(g * 1000) + 4}" text-anchor="end" font-size="${labelSize}" fill="var(--muted-fg)">${g}</text>`,
    )
    .join('')
  const showVal = bw >= 30
  const marks = rows
    .map((r, i) => {
      const x = pad + i * bw + bw * 0.2,
        w = bw * 0.6,
        y0 = y(0),
        y1 = y(r.profit),
        neg = r.profit < 0
      const dim = selected >= 0 && i !== selected ? ' opacity="0.45"' : ''
      const ring =
        i === selected
          ? ' stroke="var(--fg)" stroke-width="2"'
          : neg
            ? ' stroke="var(--chart-1)" stroke-width="1.2"'
            : ''
      const val =
        showVal || i === selected
          ? `<text x="${x + w / 2}" y="${neg ? y1 + 13 : y1 - 5}" text-anchor="middle" font-size="${labelSize}" font-weight="600" fill="var(--fg)" style="font-variant-numeric:tabular-nums">${k1(r.profit)}</text>`
          : ''
      const lab =
        bw >= 24 || i % 2 === rows.length % 2
          ? `<text x="${x + w / 2}" y="${H - 6}" text-anchor="middle" font-size="${labelSize}" fill="var(--muted-fg)">${r.short}</text>`
          : ''
      return `<rect${dim}${ring} x="${x.toFixed(1)}" y="${Math.min(y0, y1).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.abs(y1 - y0).toFixed(1)}" rx="3" fill="${neg ? `url(#${id})` : 'var(--chart-1)'}"/>${val}${lab}`
    })
    .join('')
  const best = rows.reduce((a, r) => (r.profit > a.profit ? r : a))
  const worst = rows.reduce((a, r) => (r.profit < a.profit ? r : a))
  return `<svg width="${W}" height="${H}" role="img" aria-label="${MODE_TITLE[field]} по місяцях, тис. USD: найбільший ${best.label}, ${k1(best.profit)}; найменший ${worst.label}, ${k1(worst.profit)}" style="display:block"><defs><pattern id="${id}" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="oklch(0.84 0.183 85.3 / 0.12)"/><line x1="0" y1="0" x2="0" y2="5" stroke="var(--chart-1)" stroke-width="1.4"/></pattern></defs>${grid}${marks}</svg>`
}
// Chart metric (legacy FinanceChart modes): income, profit, expenses, salaries. Profit keeps the loss hatch.
const MODES = [
  ['income', 'mIncome'],
  ['profit', 'lgProfit'],
  ['expenses', 'mExpenses'],
  ['salaries', 'mSalaries'],
]
const MODE_TITLE = {
  income: 'Дохід',
  profit: 'Чистий прибуток',
  expenses: 'Витрати',
  salaries: 'Зарплати',
}
// Touch: four 44 px options in a 2 x 2 grid under 640 (four labels do not fit one row at 320).
const modeSeg = (on, touch, W = 999) =>
  touch
    ? `<div role="radiogroup" aria-label="${S.modeLabel[0]}" style="display:grid;grid-template-columns:repeat(${W < 560 ? 2 : 4},minmax(0,1fr));gap:4px;padding:3px;border-radius:12px;background:var(--surface);border:1px solid var(--border)">${MODES.map(([f, k]) => `<button type="button" role="radio" aria-checked="${f === on}" style="height:44px;border-radius:9px;border:0;font:inherit;font-size:15px;font-weight:500;${f === on ? 'background:var(--raised);color:var(--fg)' : 'background:none;color:var(--muted-fg)'}">${c(k)}</button>`).join('')}</div>`
    : `<span role="radiogroup" aria-label="${S.modeLabel[0]}" class="row" style="gap:2px;padding:2px;border-radius:9px;background:var(--surface);border:1px solid var(--border)">${MODES.map(([f, k]) => `<button type="button" role="radio" aria-checked="${f === on}" style="height:28px;padding:0 12px;border-radius:7px;border:0;font:inherit;font-size:13px;font-weight:500;${f === on ? 'background:var(--raised);color:var(--fg)' : 'background:none;color:var(--muted-fg)'}">${c(k)}</button>`).join('')}</span>`
const seriesLegend = (k) =>
  `<div class="row" data-legend style="gap:14px;font-size:13px;flex-wrap:wrap">${c('unit', 'span', 'class="muted"')}<span class="row" style="gap:6px"><i aria-hidden="true" style="width:10px;height:10px;border-radius:2px;background:var(--chart-1)"></i>${c(k)}</span></div>`
const legendRow = () =>
  `<div class="row" data-legend style="gap:14px;font-size:13px;flex-wrap:wrap">${c('unit', 'span', 'class="muted"')}<span class="row" style="gap:6px"><i aria-hidden="true" style="width:10px;height:10px;border-radius:2px;background:var(--chart-1)"></i>${c('lgProfit')}</span><span class="row" style="gap:6px"><i aria-hidden="true" style="width:10px;height:10px;border-radius:2px;background:repeating-linear-gradient(45deg,var(--chart-1) 0 1.5px,transparent 1.5px 4px);outline:1px solid var(--chart-1)"></i>${c('lgLoss')}</span></div>`
// The selected month: the tooltip's key / value grid (keys left, amounts right, tabular), never a flowed line.
const monthGrid = (m) =>
  `<div style="display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;row-gap:2px;font-size:13px;line-height:18px;min-width:0">${fx(m.label, 'style="font-weight:600;grid-column:1 / -1"')}${c('mNet', 'span', 'class="muted"')}${fx(signed(m.profit), 'class="num" style="font-weight:600;text-align:right;white-space:nowrap"')}${c('mIncome', 'span', 'class="muted"')}${fx(money(m.income), 'class="num" style="text-align:right;white-space:nowrap"')}${c('mExpenses', 'span', 'class="muted"')}${fx(money(m.expenses), 'class="num" style="text-align:right;white-space:nowrap"')}${c('mSalaries', 'span', 'class="muted"')}${fx(money(m.salaries), 'class="num" style="text-align:right;white-space:nowrap"')}</div>`
const step = (dir, k, touch) =>
  `<button type="button" class="iconbtn" aria-label="${S[k][0]}" style="flex:none;width:${touch ? 44 : 32}px;height:${touch ? 44 : 32}px;border-radius:${touch ? 12 : 8}px;background:var(--secondary);color:var(--fg)">${icon(dir, { size: touch ? 20 : 16 })}</button>`
// The value slot is reserved at rest (hint), so selecting a month swaps its content and never moves the plot.
const SLOT_H = 92
const valueSlot = (sel, touch) =>
  `<div role="status" style="height:${SLOT_H}px;margin-top:8px">${
    sel
      ? `<div class="row" style="gap:8px;align-items:center">${step('chevron-left', 'prevMonth', touch)}<div class="grow" style="min-width:0">${monthGrid(sel)}</div>${step('chevron-right', 'nextMonth', touch)}</div>`
      : c(touch ? 'hint' : 'hintDesk', 'div', 'class="t-foot muted"')
  }</div>`
const PERIODS = ['p6', 'p12', 'pAll']
const periodSeg = (on, touch) =>
  touch
    ? segmented(
        PERIODS.map((k) => c(k)),
        on,
        { fit: true },
      ).replace('role="radiogroup"', `role="radiogroup" aria-label="${S.periodLabel[0]}"`)
    : `<span role="radiogroup" aria-label="${S.periodLabel[0]}" class="row" style="gap:2px;padding:2px;border-radius:9px;background:var(--surface);border:1px solid var(--border)">${PERIODS.map((k, i) => `<button type="button" role="radio" aria-checked="${i === on}" style="height:28px;padding:0 12px;border-radius:7px;border:0;font:inherit;font-size:13px;font-weight:500;${i === on ? 'background:var(--raised);color:var(--fg)' : 'background:none;color:var(--muted-fg)'}">${c(k)}</button>`).join('')}</span>`

function chartCard({ W, touch, period = 1, sel = -1, plotH = 220, mode = 'profit' }) {
  const rows = period === 2 ? MONTHLY : MONTHLY.slice(-12)
  const total = sum(rows, mode)
  const modeKey = MODES.find(([f]) => f === mode)[1]
  const titleKey = mode === 'profit' ? 'chartTitle' : modeKey
  return `<section class="card" aria-label="${S.chartTitle[0]}" style="padding:16px 16px 12px">
  ${touch ? `<div class="col" style="gap:8px;margin-bottom:12px">${modeSeg(mode, true, W)}${periodSeg(period, true)}</div>` : `<div class="row" style="margin-bottom:12px">${modeSeg(mode, false)}</div>`}<div class="row" style="gap:12px;align-items:flex-start"><div class="grow" style="min-width:0">${c(titleKey, 'h2', 'class="t-foot muted" style="margin:0;font-weight:500"')}<div class="row" style="gap:8px;align-items:baseline;flex-wrap:wrap">${fx(mode === 'profit' ? signed(total) : money(total), 'class="num" style="font-size:24px;line-height:30px;font-weight:700;letter-spacing:-0.02em;white-space:nowrap"')}${c(period === 2 ? 'forPeriodAll' : 'forPeriod12', 'span', 'class="t-foot muted"')}</div></div>${touch ? '' : periodSeg(period, false)}</div>
  ${valueSlot(sel >= 0 ? rows[sel] : null, touch)}
  <div style="margin-top:4px">${bars(rows, W, plotH, { selected: sel, labelSize: touch ? 11 : 12, field: mode })}</div>
  <div style="margin-top:8px">${mode === 'profit' ? legendRow() : seriesLegend(modeKey)}</div></section>`
}

function partnersCard({ wallet = true, balanced = false } = {}) {
  const ps = balanced ? PARTNERS.map((p) => ({ ...p, balance: 35200 })) : PARTNERS
  const tot = ps[0].balance + ps[1].balance
  const row = (p) => {
    const pct = Math.round((p.balance / tot) * 100)
    return `<div style="padding:10px 0"><div class="row" style="gap:10px;align-items:flex-start"><span class="av" aria-hidden="true" style="width:32px;height:32px;display:grid;place-items:center;flex:none">${fx(p.ini)}</span><div class="grow" style="min-width:0">${fx(p.name, 'style="display:block;font-size:15px;line-height:20px;font-weight:500;overflow-wrap:anywhere"')}${fx(`${pct} %`, 'class="t-foot muted num"')}</div>${fx(money(p.balance), 'class="v num" style="font-size:15px;line-height:20px;font-weight:600;white-space:nowrap"')}</div><div class="bar" style="margin:8px 0 0 42px"><i style="width:${pct}%;background:${p === ps[0] ? 'var(--chart-1)' : 'var(--chart-2)'}"></i></div></div>`
  }
  const settle = balanced
    ? `<div style="padding:12px;border-radius:12px;background:var(--surface)">${c('balanced', 'div', 'style="font-size:14px;font-weight:600;color:var(--positive)"')}${c('balancedSub', 'div', 'class="t-foot muted"')}</div>`
    : `<div style="padding:12px;border-radius:12px;background:var(--surface)">${c('settleTitle', 'div', 'class="t-foot muted"')}<div style="display:grid;grid-template-columns:minmax(0,1fr) max-content;column-gap:12px;row-gap:4px;margin-top:6px;font-size:14px;line-height:20px">${fx(ps[0].name, 'style="overflow-wrap:anywhere"')}${c('sends', 'span', 'class="muted" style="text-align:right"')}${fx(ps[1].name, 'style="overflow-wrap:anywhere"')}${c('receives', 'span', 'class="muted" style="text-align:right"')}</div><div class="num" style="margin-top:6px;font-size:18px;font-weight:700;white-space:nowrap">${fx(money(DEBT))}</div></div>`
  return `<section class="card" aria-label="${S.partners[0]}" style="padding:16px">
  ${c('company', 'h2', 'class="t-foot muted" style="margin:0;font-weight:500"')}
  <div class="num" style="font-size:24px;line-height:30px;font-weight:700;letter-spacing:-0.02em;color:var(--primary);white-space:nowrap;margin-top:2px">${fx(money(COMPANY.balance, 'USDT'), 'style="color:var(--primary)"')}</div>
  ${wallet ? `<div class="mono" style="margin-top:4px">${fx(COMPANY.wallet)}</div>` : c('noWallet', 'div', 'class="t-foot muted" style="margin-top:4px"')}
  <div style="height:1px;background:var(--separator);margin:14px 0 10px"></div>
  <div class="row" style="gap:8px;align-items:baseline">${c('partners', 'h3', 'class="grow" style="margin:0;font-size:15px;font-weight:600"')}<span class="t-foot muted">${c('total')}${fx(` ${money(tot)}`, 'class="num" style="color:var(--fg);font-weight:600"')}</span></div>
  ${ps.map(row).join('')}
  <div style="margin-top:8px">${settle}</div></section>`
}

const pillOf = (st) => `<span class="pill sm ${TONE[st]}">${c(st)}</span>`
const countOf = (r) => fx(`${r.submitted} з ${r.expected}`, 'class="num"')
function rcvRow(r, { open = false } = {}) {
  const tg = r.missing.length
    ? `<button type="button" class="iconbtn tg" aria-expanded="${open}" aria-label="${S[open ? 'collapse' : 'expand'][0]}: ${r.name}">${icon(open ? 'chevron-up' : 'chevron-down', { size: 20 })}</button>`
    : '<span class="tg" aria-hidden="true"></span>'
  const miss = open
    ? `<div class="miss">${c('missingTitle', 'div', 'class="t-foot muted"')}<ul>${r.missing.map(([p, st]) => `<li>${fx(p)}</li><li style="text-align:right">${pillOf(st)}</li>`).join('')}</ul></div>`
    : ''
  return `<div class="rcv" data-trow><span class="av" aria-hidden="true">${fx(r.ini)}</span><span class="nm">${fx(r.name)}</span><span class="pl">${pillOf(r.st)}</span><span class="mt">${c(r.role)}</span><span class="ct">${countOf(r)}</span>${tg}</div>${miss}`
}
function rcvTable(open) {
  const head = `<tr><th scope="col">${c('colReceiver')}</th><th scope="col" style="width:140px">${c('colRole')}</th><th scope="col" style="width:110px">${c('colProjects')}</th><th scope="col" style="width:170px">${c('colStatus')}</th><th scope="col" style="width:52px">${c('expand', 'span', 'class="sr"')}</th></tr>`
  const tr = (r) =>
    `<tr data-trow><td><div class="row" style="gap:10px;align-items:flex-start"><span class="av" aria-hidden="true" style="width:24px;height:24px;font-size:11px;display:grid;place-items:center;flex:none">${fx(r.ini)}</span>${fx(r.name)}</div></td><td class="muted">${c(r.role)}</td><td class="muted">${countOf(r)}</td><td>${pillOf(r.st)}</td><td style="padding:3px 8px">${r.missing.length ? `<button type="button" class="iconbtn" aria-expanded="${open && r === RECEIVERS[0]}" aria-label="${S[open && r === RECEIVERS[0] ? 'collapse' : 'expand'][0]}: ${r.name}" style="width:32px;height:32px">${icon(open && r === RECEIVERS[0] ? 'chevron-up' : 'chevron-down', { size: 16 })}</button>` : ''}</td></tr>${
      open && r === RECEIVERS[0]
        ? `<tr style="background:var(--surface)"><td colspan="5" style="padding:10px 12px 2px 46px;border-bottom:0">${c('missingTitle', 'div', 'class="t-foot muted"')}</td></tr>${r.missing.map(([p, st]) => `<tr style="background:var(--surface)"><td colspan="3" style="padding:4px 12px 4px 46px;border-bottom:0">${fx(p)}</td><td style="padding:4px 12px;border-bottom:0">${pillOf(st)}</td><td style="border-bottom:0"></td></tr>`).join('')}<tr style="background:var(--surface)"><td colspan="5" style="padding:0;height:8px"></td></tr>`
        : ''
    }`
  return `<div class="box"><table class="tbl" aria-label="${S.compliance[0]}"><colgroup><col><col style="width:140px"><col style="width:110px"><col style="width:170px"><col style="width:52px"></colgroup><thead>${head}</thead><tbody>${RECEIVERS.map(tr).join('')}</tbody></table></div>`
}
function complianceSec(cls, { state = 'ok', open = false } = {}) {
  const items = [
    ['cTotal', fx(`${CT.submitted} з ${CT.expected}`), c('cTotalSub')],
    ['cDone', fx(String(CT.done))],
    ['cLag', fx(String(CT.lag))],
    ['cPending', fx(String(CT.pending))],
  ]
  const trail = fx(S.cMonth[0], 'class="t-foot muted"').replace(
    'data-fixture',
    `data-copy="cMonth"`,
  )
  let body
  if (state === 'error')
    body = `<div class="box" role="alert" style="padding:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><span style="color:var(--destructive);flex:none">${icon('cloud-alert', { size: 20 })}</span>${c('cError', 'span', 'class="grow" style="font-size:14px;line-height:20px;min-width:180px"')}${retryBtn(cls)}</div>`
  else if (state === 'empty')
    body = `<div class="box" style="padding:16px">${c('cEmpty', 'div', 'class="t-foot muted"')}</div>`
  else {
    const kp =
      cls === 'phone'
        ? `<div class="box">${items.map(([k, v, s]) => kvRow(k, v, s)).join('')}</div>`
        : `<div class="tiles" style="grid-template-columns:repeat(${cls === 'tablet' ? 2 : 4},minmax(0,1fr))">${items.map(([k, v, s]) => tile(k, v, s)).join('')}</div>`
    const list =
      cls === 'desk'
        ? rcvTable(open)
        : `<div class="box">${RECEIVERS.map((r, i) => rcvRow(r, { open: open && i === 0 })).join('')}</div>`
    body = `${kp}<div style="height:12px"></div>${list}`
  }
  return `<section class="sec" aria-label="${S.compliance[0]}">${h2('compliance', trail)}${body}</section>`
}
const retryBtn = (cls) =>
  `<button type="button" class="btn secondary" style="${cls === 'desk' ? 'min-height:32px;font-size:13px;padding:0 12px' : ''}">${icon('rotate-cw', { size: 16 })}${c('retry')}</button>`
const stateBlock = ({ ic, tone = 'var(--muted-fg)', title, text, action = '', alert = false }) =>
  `<div ${alert ? 'role="alert"' : ''} class="card col" style="align-items:flex-start;gap:6px;padding:24px 20px">
  <span style="width:48px;height:48px;border-radius:14px;background:var(--surface);border:1px solid var(--border);display:grid;place-items:center;color:${tone}">${icon(ic, { size: 22 })}</span>
  ${c(title, 'div', 'class="t-head" style="margin-top:8px"')}${c(text, 'div', 'class="t-foot muted" style="max-width:420px"')}${action ? `<div style="margin-top:12px">${action}</div>` : ''}</div>`
const offlineBanner = `<div role="status" class="row" style="gap:8px;padding:8px 12px;border-radius:12px;background:var(--surface);border:1px solid var(--border);font-size:14px;line-height:18px;align-items:flex-start"><span style="color:var(--warning);flex:none">${icon('wifi-off', { size: 16 })}</span>${c('offline')}</div>`

// One block order on every class: all-time KPIs, the chart, company account and partners, months, income control.
function content(cls, W, o) {
  const {
    state = 'ok',
    period = 1,
    sel = -1,
    mode = 'profit',
    wallet = true,
    balanced = false,
    comp = 'ok',
    open = false,
  } = o
  const touch = cls !== 'desk'
  const plotH = cls === 'phone' ? (W <= 320 ? 180 : 200) : 240
  const gap = cls === 'phone' ? 20 : 24
  const col = (x) => `<div class="col" style="gap:${gap}px">${x}</div>`
  if (state === 'error')
    return col(
      stateBlock({
        ic: 'cloud-alert',
        tone: 'var(--destructive)',
        title: 'errorTitle',
        text: 'errorText',
        action: retryBtn(cls),
        alert: true,
      }),
    )
  if (state === 'empty')
    return col(
      `${kpiGroup('allTime', ALLTIME(true), cls)}${stateBlock({ ic: 'chart-column', title: 'emptyTitle', text: 'emptyText' })}${partnersCard({ wallet: false, balanced: true })}${complianceSec(cls, { state: 'empty' })}`,
    )
  const chartW = o.chartW
  const chart = chartCard({ W: chartW, touch, period, sel, plotH, mode })
  const partners = partnersCard({ wallet, balanced })
  const pair = o.side
    ? `<div style="display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:16px;align-items:start">${chart}${partners}</div>`
    : `${chart}${partners}`
  const html = col(
    `${state === 'offline' ? offlineBanner : ''}${kpiGroup('allTime', ALLTIME(false), cls)}${pair}${kpiGroup('months', MONTHS_KPI(period), cls)}${complianceSec(cls, { state: comp, open })}`,
  )
  // Skeleton: the same blocks at the same size; placeholders carry no readable text (skipped by the copy checks).
  return state === 'loading'
    ? `<div class="skel" role="status" aria-label="${S.loading[0]}">${html.replace(/data-copy="\w+"|data-fixture/g, 'data-foundation')}</div>`
    : html
}

// ---------- Shells ----------
function phoneFrame(w, h, o) {
  const html = tabScreen({
    w,
    h,
    role: 'ADMIN',
    active: '/stats',
    title: S.title[0],
    body: `<div data-screen style="padding:0 16px 24px">${content('phone', w, { ...o, chartW: w - 66 })}</div>`,
  })
  return html.replace(
    /<div class="t-large">([^<]*)<\/div>/,
    '<h1 class="t-large" style="margin:0">$1</h1>',
  )
}
function railItems(role) {
  const rest = GROUPS.flatMap((g) => g.items).filter(
    (d) => allowed(role).includes(d) && !TABS[role].includes(d),
  )
  return [...TABS[role], ...rest]
}
function rail(h) {
  const item = (d, on, label, ic) =>
    `<div class="col" ${on ? 'aria-current="page"' : ''} style="align-items:center;gap:4px;width:68px;padding:8px 0;border-radius:14px;${on ? 'background:var(--raised)' : ''};color:${on ? 'var(--fg)' : 'var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(ic, { size: 24, stroke: on ? 2.1 : 1.75 })}</span><span style="font-size:11px;line-height:13px;font-weight:500;text-align:center;max-width:66px">${label}</span></div>`
  const shown = railItems('ADMIN').slice(0, 6)
  return `<nav aria-label="Основна навігація" class="col" style="width:80px;flex:none;align-items:center;gap:2px;padding:12px 0 20px;border-right:1px solid var(--border);background:oklch(0.095 0.002 85)">
  ${brandMark(36)}<div style="height:10px"></div>
  <div aria-label="Нова транзакція" role="button" style="width:52px;height:52px;border-radius:16px;background:var(--primary);color:var(--primary-fg);display:grid;place-items:center;margin-bottom:10px">${icon('plus', { size: 24, stroke: 2.4 })}</div>
  ${shown.map((d) => item(d, d === '/stats', DEST[d].label, DEST[d].icon)).join('')}${shown.includes('/stats') ? '' : item('/stats', true, DEST['/stats'].label, DEST['/stats'].icon)}${item('more', false, 'Ще', 'ellipsis')}
  <div style="flex:1"></div></nav>`
}
function tabletFrame(w, h, o) {
  return `<div class="device touch" style="width:${w}px;height:${h}px;position:relative">
  <div class="row" style="height:24px;padding:0 20px;justify-content:space-between;font-size:13px;font-weight:600;flex:none"><span>9:41 вт 17 лист.</span><span class="row" style="gap:6px">${icon('wifi', { size: 14, stroke: 2.2 })}100%</span></div>
  <div class="row grow" style="align-items:stretch;min-height:0;position:relative">${rail(h)}
  <section aria-label="${S.title[0]}" class="col grow" style="min-width:0">
  <div class="row" data-panehead style="height:56px;padding:0 8px 0 24px;flex:none"><h1 class="grow t-title" style="margin:0">${S.title[0]}</h1><button type="button" class="iconbtn" aria-label="${S.notif[0]}">${icon('bell', { size: 22 })}<i class="dot"></i></button></div>
  <div data-screen style="flex:1;min-height:0;overflow:hidden;padding:8px 24px 24px">${content('tablet', w, { ...o, chartW: w - 80 - 48 - 34 })}</div></section></div>
  <div class="homebar" style="width:180px"></div></div>`
}
function sidebar() {
  const ok = new Set(allowed('ADMIN'))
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
            const on = d === '/stats'
            return `<div class="row" ${on ? 'aria-current="page"' : ''} style="gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:14px;font-weight:${on ? 600 : 500};${on ? 'background:var(--raised);color:var(--fg);box-shadow:inset 2px 0 0 var(--primary)' : 'color:var(--muted-fg)'}"><span style="color:${on ? 'var(--primary)' : 'inherit'}">${icon(DEST[d].icon, { size: 17 })}</span><span class="grow">${DEST[d].label}</span></div>`
          })
          .join('')}`,
    )
    .join('')}<div style="flex:1"></div></nav>`
}
function desktopFrame(w, h, o) {
  const main = Math.min(w - 248, 1320) - 48
  const side = w >= 1440
  const chartW = side ? Math.floor(((main - 16) * 2) / 3) - 34 : main - 34
  return `<div class="device" style="width:${w}px;height:${h}px;flex-direction:row;position:relative">${sidebar()}
  <main class="grow col" style="min-width:0">
  <header class="row" style="height:56px;flex:none;padding:0 20px 0 24px;gap:12px;border-bottom:1px solid var(--border)">
    <div class="grow row" style="gap:8px;font-size:14px"><span class="muted">${S.crumb[0]}</span><span class="muted">${icon('chevron-right', { size: 14 })}</span><h1 style="font-size:14px;font-weight:600;margin:0">${S.title[0]}</h1></div>
    <button type="button" class="iconbtn" style="width:36px;height:36px" aria-label="${S.notif[0]}">${icon('bell', { size: 18 })}<i class="dot" style="top:7px;right:7px"></i></button></header>
  <div data-screen style="flex:1;min-height:0;overflow:hidden;padding:20px 24px 24px;${w >= 1440 ? 'max-width:1320px' : ''}">${content('desk', w, { ...o, chartW, side })}</div></main></div>`
}

// ---------- Frame matrix ----------
const SIZES = [
  [320, 2900],
  [375, 2760],
  [768, 2060],
  [1024, 1960],
  [1440, 1500],
]
const wrap = (html, w) => page(`<style>${CSS}</style>${html}`, { width: w })
function frameFor(base, w, h, o = {}) {
  const html =
    w < 640 ? phoneFrame(w, h, o) : w < 1024 ? tabletFrame(w, h, o) : desktopFrame(w, h, o)
  return { name: `${base}-${w}`, base, width: w, height: h, html: wrap(html, w), forbid: [] }
}
const VARIANTS = [
  ['overview', {}],
  ['month-selected', { sel: 10 }],
  ['period-all', { period: 2 }],
  ['mode-income', { mode: 'income' }],
  ['loading', { state: 'loading' }],
  ['empty', { state: 'empty' }],
  ['error', { state: 'error' }],
  ['offline', { state: 'offline' }],
  ['compliance-error', { comp: 'error' }],
  ['receiver-open', { open: true }],
  ['balanced-no-wallet', { wallet: false, balanced: true }],
]
export function frames() {
  return VARIANTS.flatMap(([base, o]) => SIZES.map(([w, h]) => frameFor(base, w, h, o)))
}
