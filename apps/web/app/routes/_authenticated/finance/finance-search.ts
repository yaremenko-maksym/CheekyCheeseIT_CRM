/**
 * Finance list URL state (spec `docs/design/screens/finance-list/finance-list.md` §6.1) and the
 * client derivation over the cached transactions array (§9.1: filters, search, month, sort and
 * page cost 0 requests). Pure, so it is unit-tested without the router or the query client.
 */
import { z } from 'zod'
import {
  dropIncomeStatusSchema,
  transactionBusinessDay,
  transactionStatusSchema,
  transactionTypeSchema,
  type DropIncomeStatus,
  type TransactionDto,
} from '@crm/shared'
import { safeToUsd, type ExchangeRates } from './constants'
import { counterpartyTitle } from './list-view'
import { compareTxByDate } from './sort'

/** Desktop pager page size (A-5: the pager shows from 51 matching rows). */
export const DEFAULT_PAGE_SIZE = 50

export type FinanceSort = 'date' | 'amount' | 'description'
export type FinanceDir = 'asc' | 'desc'

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/

// Each field drops an invalid value on its own (`.catch(undefined)`): one bad parameter never
// discards the others, and `validateSearch` never throws or redirects (§6.1).
const financeSearchSchema = z.object({
  q: z.string().trim().min(1).max(200).optional().catch(undefined),
  type: transactionTypeSchema.optional().catch(undefined),
  status: transactionStatusSchema.optional().catch(undefined),
  month: z.string().regex(MONTH_RE).optional().catch(undefined),
  // The router parses `?deleted=1` to the number 1; a hand-written link may carry the string.
  deleted: z.coerce.string().pipe(z.literal('1')).optional().catch(undefined),
  // Stryker disable next-line StringLiteral: 'date' is the default; output omits it whether it parses or is dropped ('amount' / 'description' are pinned by tests)
  sort: z.enum(['date', 'amount', 'description']).optional().catch(undefined),
  // Stryker disable next-line StringLiteral: 'desc' is the default; output omits it whether it parses or is dropped ('asc' is pinned by tests)
  dir: z.enum(['asc', 'desc']).optional().catch(undefined),
  queue: z.literal('validate').optional().catch(undefined),
  page: z.coerce.number().int().min(1).optional().catch(undefined),
  // The open transaction: a detail that is a screen of its own has an address (use-detail-address).
  tx: z.string().uuid().optional().catch(undefined),
  // DROP cabinet filters (SOL-M-4): its own income status enum and a period preset.
  income: dropIncomeStatusSchema.optional().catch(undefined),
  period: z.enum(['current', 'prev', '3m']).optional().catch(undefined),
})

export type FinanceSearch = {
  q?: string
  type?: TransactionDto['type']
  status?: TransactionDto['status']
  month?: string
  deleted?: '1'
  sort?: FinanceSort
  dir?: FinanceDir
  queue?: 'validate'
  page?: number
  tx?: string
  income?: DropIncomeStatus
  period?: 'current' | 'prev' | '3m'
}

/** `validateSearch` for `/finance`. Defaults are omitted so the URL stays short. */
export function parseFinanceSearch(raw: Record<string, unknown>): FinanceSearch {
  const parsed = financeSearchSchema.parse(raw)
  const out: FinanceSearch = {}
  if (parsed.q !== undefined) out.q = parsed.q
  if (parsed.type !== undefined) out.type = parsed.type
  if (parsed.status !== undefined) out.status = parsed.status
  if (parsed.month !== undefined) out.month = parsed.month
  if (parsed.deleted !== undefined) out.deleted = parsed.deleted
  if (parsed.sort !== undefined && parsed.sort !== 'date') out.sort = parsed.sort
  if (parsed.dir !== undefined && parsed.dir !== 'desc') out.dir = parsed.dir
  if (parsed.queue !== undefined) out.queue = parsed.queue
  // Stryker disable next-line ConditionalExpression: `undefined > 1` is false, so dropping the undefined check changes nothing
  if (parsed.page !== undefined && parsed.page > 1) out.page = parsed.page
  if (parsed.tx !== undefined) out.tx = parsed.tx
  if (parsed.income !== undefined) out.income = parsed.income
  if (parsed.period !== undefined) out.period = parsed.period
  return out
}

/**
 * Applies a change to the URL state. `page` resets to 1 on any filter, search, sort or month
 * change (§6.1); `undefined` in the patch removes that parameter. Re-parsed, so defaults drop out.
 */
export type FinanceSearchPatch = { [K in keyof FinanceSearch]?: FinanceSearch[K] | undefined }

export function patchSearch(current: FinanceSearch, patch: FinanceSearchPatch): FinanceSearch {
  const keys = Object.keys(patch)
  // Stryker disable next-line ConditionalExpression,StringLiteral: a non-empty patch of only `page` carries `page`, which the next line keeps anyway
  const resetsPage = keys.some((k) => k !== 'page')
  const merged: Record<string, unknown> = { ...current, ...patch }
  if (resetsPage && !('page' in patch)) delete merged['page']
  return parseFinanceSearch(merged)
}

/** One «Скинути» rule (§6.1, P6): clears every filter, sort, queue and page; keeps `q`. */
export function resetFilters(search: FinanceSearch): FinanceSearch {
  return search.q === undefined ? {} : { q: search.q }
}

/**
 * The empty state's button (A-11): with any filter active it clears the filters and `q`;
 * when only `q` narrows the list it clears `q` alone and keeps the sort.
 */
export function clearForEmptyState(search: FinanceSearch): FinanceSearch {
  const { q: _q, ...rest } = search
  return hasActiveFilters(search) ? {} : rest
}

/**
 * SOL-M-5: the URL state this role can use. `deleted` and `queue` are ADMIN-only (the API and the
 * list ignore them for anyone else), so a deep link carrying them draws no chip, count or empty state.
 */
export function roleEffectiveSearch(search: FinanceSearch, role: string): FinanceSearch {
  if (role === 'ADMIN') return search
  const { deleted: _deleted, queue: _queue, ...rest } = search
  return rest
}

/** Filters that «Скинути» clears (not `q`, not sort / dir / page). */
export function hasActiveFilters(search: FinanceSearch): boolean {
  return (
    search.type !== undefined ||
    search.status !== undefined ||
    search.month !== undefined ||
    search.deleted !== undefined ||
    search.queue !== undefined
  )
}

/**
 * The incomes that wait for the ADMIN's validation: one predicate for the preset's count, its filter
 * and the queue of `ValidateDialog`. A deleted row and a row of the former partner's period are
 * read-only. Which row carries «Валідувати» of its own is `getRowActions`.
 */
export function isValidateQueueRow(
  tx: Pick<TransactionDto, 'type' | 'status' | 'deletedAt' | 'adminPeriod'>,
): boolean {
  return (
    (tx.type === 'SENIOR_INCOME' || tx.type === 'DROP_INCOME') &&
    tx.status === 'PENDING' &&
    !tx.deletedAt &&
    !tx.adminPeriod
  )
}

// Stryker disable next-line StringLiteral: `new Intl.Collator('')` throws RangeError at module load, so every importing spec fails to load; Vitest reports that as zero tests and Stryker as a zero-test survivor (re-run alone twice, 2026-12-05)
const ukCollator = new Intl.Collator('uk')

/**
 * Amount by the displayed USD value (M6, behaviour change against the raw `parseFloat` order).
 * Without usable rates nothing is converted, so the stored amount orders the list (§6.2).
 */
function amountKey(tx: TransactionDto, rates: ExchangeRates | undefined): number {
  return (rates ? safeToUsd(tx.amount, tx.currency, rates) : null) ?? parseFloat(tx.amount)
}

/** Rates every currency can convert with; a zero or broken rate counts as none, for every row alike. */
function usableRates(rates: ExchangeRates | undefined): ExchangeRates | undefined {
  // Stryker disable next-line ConditionalExpression,LogicalOperator,StringLiteral: EUR converts through usdUah, so the EUR check alone already fails on a missing or broken UAH rate; the rates and UAH checks are redundant and their mutants equivalent
  return rates && safeToUsd(1, 'UAH', rates) !== null && safeToUsd(1, 'EUR', rates) !== null
    ? rates
    : undefined
}

function comparator(
  sort: FinanceSort,
  dir: FinanceDir,
  ctx: FinanceListContext,
): (a: TransactionDto, b: TransactionDto) => number {
  const rates = usableRates(ctx.rates)
  const title = (tx: TransactionDto) =>
    counterpartyTitle(tx, ctx.role, ctx.currentUserId, ctx.companyLabel)
  const mul = dir === 'asc' ? 1 : -1
  if (sort === 'date') return (a, b) => compareTxByDate(a, b, dir)
  const primary =
    sort === 'amount'
      ? (a: TransactionDto, b: TransactionDto) => amountKey(a, rates) - amountKey(b, rates)
      : (a: TransactionDto, b: TransactionDto) => ukCollator.compare(title(a), title(b))
  // Ties fall back to date:desc whatever the direction (§6.1).
  // Stryker disable next-line StringLiteral: compareTxByDate reads any dir but 'asc' as descending
  return (a, b) => mul * primary(a, b) || compareTxByDate(a, b, 'desc')
}

const ROLES_IGNORING_MONTH = new Set(['HR', 'JUNIOR'])

export type FinanceListContext = {
  role: string
  rates: ExchangeRates | undefined
  /** The search and `sort=description` read the shown title, which depends on the viewer (§3.5). */
  currentUserId: string | null | undefined
  /** The localized «Рахунок компанії» (from `useLingui`, so it is passed in). */
  companyLabel: string
  /** The names a row shows (`useShownPartyNames`): the search finds these, never a raw code. */
  partyNames: (tx: TransactionDto) => (string | null | undefined)[]
  /** `false` on the phone: it renders from memory in batches and ignores `page` (§6.2). */
  paged?: boolean
}

export type FinanceListView = {
  rows: TransactionDto[]
  /** Matching rows before paging («18 з 132», «З 1 до 50 із 132»). */
  total: number
  page: number
  pageCount: number
  /** A-5: the pager shows only from 51 matching rows. */
  showPager: boolean
}

export function applyFinanceSearch(
  transactions: readonly TransactionDto[],
  search: FinanceSearch,
  ctx: FinanceListContext,
): FinanceListView {
  const q = search.q?.toLowerCase()
  const month = ROLES_IGNORING_MONTH.has(ctx.role) ? undefined : search.month
  const queue = ctx.role === 'ADMIN' ? search.queue : undefined

  const matching = transactions.filter((tx) => {
    if (search.type && tx.type !== search.type) return false
    if (search.status && tx.status !== search.status) return false
    if (queue && !isValidateQueueRow(tx)) return false
    if (month && transactionBusinessDay(tx.txDate, tx.createdAt)?.slice(0, 7) !== month)
      return false
    if (q) {
      const title = counterpartyTitle(tx, ctx.role, ctx.currentUserId, ctx.companyLabel)
      const haystack = [title, ...ctx.partyNames(tx), tx.projectName]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      if (!haystack.includes(q)) return false
    }
    return true
  })

  // Stryker disable next-line StringLiteral: any dir but 'asc' sorts descending, so the 'desc' fallback is equivalent (the 'date' fallback is pinned by the default-order test)
  const sorted = matching.sort(comparator(search.sort ?? 'date', search.dir ?? 'desc', ctx))
  const total = sorted.length
  const showPager = total > DEFAULT_PAGE_SIZE
  if (ctx.paged === false || !showPager) {
    return {
      rows: sorted,
      total,
      page: 1,
      pageCount: 1,
      // Stryker disable next-line ConditionalExpression: inside this branch the expression is always false, so `false` is equivalent (`true` is caught by tests)
      showPager: ctx.paged !== false && showPager,
    }
  }
  const pageCount = Math.ceil(total / DEFAULT_PAGE_SIZE)
  const page = Math.min(search.page ?? 1, pageCount)
  return {
    rows: sorted.slice((page - 1) * DEFAULT_PAGE_SIZE, page * DEFAULT_PAGE_SIZE),
    total,
    page,
    pageCount,
    showPager,
  }
}
