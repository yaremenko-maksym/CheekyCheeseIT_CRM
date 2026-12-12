import { COMPANY_ACCOUNT_LABEL, transactionBusinessDay, type TransactionDto } from '@crm/shared'
import { formatAmount } from '@/lib/format-amount'
import { displayCounterpartyLabel } from './components/counterparty-label'
import { safeToUsd, type ExchangeRates } from './constants'

/** U+2212 and «+»: the glyph is spoken as a word («мінус» / «плюс»), never a hyphen-minus. */
export type AmountSign = '−' | '+'

/** Types the company account pays out of, whatever their labels say (§3.5 table). */
// The company account as a receiver: the code, or the brand the API writes on a payout request.
const COMPANY_SIDE = new Set([COMPANY_ACCOUNT_LABEL, 'CheekyCheeseIT'])

const COMPANY_PAYS = new Set<TransactionDto['type']>([
  'EXPENSE',
  'SALARY',
  'SENIOR_PENDING_PAYOUT',
  'SENIOR_PAID',
  'DROP_PENDING_PAYOUT',
  // SR-M-1: a manager's payout debits the company account like a SALARY (API `companyAccountBalance`).
  'MANAGER_PAYOUT',
])

/**
 * §3.5 (OP-30): signed by the viewer's side. ADMIN's side is the company account; a person's side
 * is themselves. Money leaving the side is «−»; arriving, or no side at all, is «+».
 */
export function amountSign(
  tx: TransactionDto,
  role: string,
  currentUserId: string | null | undefined,
): AmountSign {
  if (role !== 'ADMIN') {
    if (currentUserId && tx.receiverId === currentUserId) return '+'
    if (currentUserId && tx.senderId === currentUserId) return '−'
  }
  if (COMPANY_PAYS.has(tx.type) || tx.senderLabel === COMPANY_ACCOUNT_LABEL) return '−'
  return '+'
}

/**
 * The row title («Опис»): one function for the cell and for `sort=description`, so the order
 * follows what is shown. §3.5: a person sees the other side of their own row; ADMIN sees the
 * counterparty of the company account. Names win over labels; the company code is localized.
 */
export function counterpartyTitle(
  tx: TransactionDto,
  role: string,
  me: string | null | undefined,
  company: string,
): string {
  const label = (v: string | null | undefined) => displayCounterpartyLabel(v, company)
  const sender = tx.senderName ?? label(tx.senderLabel) ?? tx.projectName
  const receiver = tx.receiverName ?? label(tx.receiverLabel)
  if (role !== 'ADMIN' && me && tx.receiverId === me) return sender ?? ''
  if (role !== 'ADMIN' && me && tx.senderId === me) return receiver ?? company
  // SOL-M-3: money arriving at the company account is titled by who paid (a senior's payout).
  // Stryker disable next-line StringLiteral: neither '' nor any placeholder is in COMPANY_SIDE, so a missing label is never the company either way
  if (!tx.receiverId && !tx.receiverName && COMPANY_SIDE.has(tx.receiverLabel ?? ''))
    // Stryker disable next-line StringLiteral: unreachable, the receiver label above is a company label, so `receiver` is never null here
    return sender ?? receiver ?? ''
  return receiver ?? sender ?? ''
}

/** R4-09: «+» takes the positive ink only on a live row; a rejected or deleted row keeps the default. */
export function amountTone(sign: AmountSign, tx: TransactionDto): 'positive' | 'default' {
  return sign === '+' && tx.status !== 'REJECTED' && !tx.deletedAt ? 'positive' : 'default'
}

export type AmountFigure = { text: string; tone: 'positive' | 'default'; approx: boolean }

/**
 * The signed figure of a row: USD / USDT as stored, any other currency «≈» in USD when rates exist.
 * SR-M-2: a MANAGER's rows arrive without parties, so a sign would be a guess by type; he reads the
 * amount unsigned in the default tone, as on main.
 */
export function amountFigure(
  tx: TransactionDto,
  role: string,
  currentUserId: string | null | undefined,
  rates: ExchangeRates | undefined,
): AmountFigure {
  const sign = role === 'MANAGER' ? '' : amountSign(tx, role, currentUserId)
  // A missing or broken rate shows the stored currency (SOL-M-1), never «≈ +Infinity USD».
  const usd =
    tx.currency !== 'USD' && tx.currency !== 'USDT'
      ? safeToUsd(tx.amount, tx.currency, rates)
      : null
  const approx = usd !== null
  const text = approx
    ? `≈ ${sign}${formatAmount(usd, 'USD')}`
    : `${sign}${formatAmount(tx.amount, tx.currency)}`
  return { text, tone: sign ? amountTone(sign, tx) : 'default', approx }
}

export type DayKind =
  { kind: 'today' } | { kind: 'yesterday' } | { kind: 'date'; withYear: boolean }

function previousDay(day: string): string {
  const d = new Date(`${day}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/** M12: «Сьогодні», «Вчора», else the date; the year only for another year. Both are Kyiv days. */
export function dayKind(day: string, today: string): DayKind {
  if (day === today) return { kind: 'today' }
  if (day === previousDay(today)) return { kind: 'yesterday' }
  return { kind: 'date', withYear: day.slice(0, 4) !== today.slice(0, 4) }
}

export type DayGroup = { day: string; rows: TransactionDto[] }

/** Consecutive rows of one Kyiv business day; the caller's order is kept (date sort). */
export function groupByDay(rows: readonly TransactionDto[]): DayGroup[] {
  const groups: DayGroup[] = []
  for (const tx of rows) {
    const day = transactionBusinessDay(tx.txDate, tx.createdAt) ?? ''
    const last = groups.at(-1)
    if (last && last.day === day) last.rows.push(tx)
    else groups.push({ day, rows: [tx] })
  }
  return groups
}
