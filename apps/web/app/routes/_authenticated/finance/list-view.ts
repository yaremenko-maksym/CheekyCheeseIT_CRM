import { COMPANY_ACCOUNT_LABEL, transactionBusinessDay, type TransactionDto } from '@crm/shared'

/** U+2212 and «+»: the glyph is spoken as a word («мінус» / «плюс»), never a hyphen-minus. */
export type AmountSign = '−' | '+'

/** Types the company account pays out of, whatever their labels say (§3.5 table). */
const COMPANY_PAYS = new Set<TransactionDto['type']>([
  'EXPENSE',
  'SALARY',
  'SENIOR_PENDING_PAYOUT',
  'SENIOR_PAID',
  'DROP_PENDING_PAYOUT',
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

/** R4-09: «+» takes the positive ink only on a live row; a rejected or deleted row keeps the default. */
export function amountTone(sign: AmountSign, tx: TransactionDto): 'positive' | 'default' {
  return sign === '+' && tx.status !== 'REJECTED' && !tx.deletedAt ? 'positive' : 'default'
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
