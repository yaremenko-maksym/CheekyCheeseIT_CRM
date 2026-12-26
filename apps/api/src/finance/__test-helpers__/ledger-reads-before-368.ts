import { HttpStatus } from '@nestjs/common'
import { eq, isNotNull, isNull, or } from 'drizzle-orm'
import { MONEY_SCALE, type SessionUser } from '@crm/shared'
import { apiError } from '../../common/api-error'
import type { DatabaseService } from '../../database/database.service'
import {
  nonDeletedTransactions,
  pendingObligations,
  transactions,
  users,
} from '../../database/schema'
import { convertToBase, type BalanceCurrency, type BalanceResult } from '../balance.service'
import { computeDropAggregate, countsForDropAggregate } from '../drop-distribution.util'
import { countsForHolding, holdingBalance, holdingRowRates } from '../holding'
import type { ExchangeRateResult, NbuCurrencyService } from '../nbu-currency.service'
import { LEGACY_LAST_PERIOD_MONTH } from '../period-month.util'
import { anyStale, pricedStale } from '../row-day-rates'
import { transactionBusinessMonth } from '../transaction-date.util'
import type { TxWithRelations } from '../transaction-mapper.util'

/**
 * The balance and summary reads as they were before backlog 368: each loads the whole ledger and
 * adds it up in JavaScript. Kept unchanged (comments removed) as the reference that
 * `ledger-reads-parity.integration.spec.ts` compares the current reads with, number by number.
 * A later change of a money rule changes both, or replaces that spec.
 */
type LedgerRow = typeof nonDeletedTransactions.$inferSelect

function toTarget(
  tx: LedgerRow,
  amount: number,
  currency: BalanceCurrency,
  rowRates: ReadonlyMap<LedgerRow, ExchangeRateResult>,
  live: ExchangeRateResult,
): number {
  return convertToBase(amount, tx.currency as BalanceCurrency, currency, rowRates.get(tx) ?? live)
}

export class LedgerReadsBefore368 {
  constructor(
    private readonly db: DatabaseService,
    private readonly nbu: NbuCurrencyService,
  ) {}

  async getAdminBalance(
    adminId: string,
    currency: BalanceCurrency = 'USD',
  ): Promise<BalanceResult> {
    const rates = await this.nbu.getRates()
    const allTxs = await this.db.db.select().from(nonDeletedTransactions)

    const bucket = (tx: LedgerRow): 'income' | 'dividends' | 'expenses' | null => {
      const recipient = tx.recipientId ?? tx.receiverId
      if (
        tx.type === 'ADMIN_INCOME' &&
        recipient === adminId &&
        tx.fundingSource !== 'COMPANY_ACCOUNT'
      )
        return 'income'
      if (tx.type === 'DIVIDEND_TO_ADMIN' && recipient === adminId) return 'dividends'
      if (tx.type === 'EXPENSE' && tx.senderId === adminId && tx.status === 'PAID')
        return 'expenses'
      return null
    }
    const rowRates = await holdingRowRates(
      allTxs,
      (tx) => bucket(tx) !== null,
      this.nbu,
      rates,
      'getAdminBalance',
      currency,
    )

    const scaled = { income: 0, dividends: 0, expenses: 0 }
    for (const tx of allTxs) {
      const key = bucket(tx)
      const amt = parseFloat(tx.amount)
      if (key === null || !Number.isFinite(amt)) continue
      scaled[key] += Math.round(toTarget(tx, amt, currency, rowRates, rates) * MONEY_SCALE)
    }

    const income = scaled.income / MONEY_SCALE
    const dividends = scaled.dividends / MONEY_SCALE
    const expenses = scaled.expenses / MONEY_SCALE
    const balance = (scaled.income + scaled.dividends - scaled.expenses) / MONEY_SCALE
    return {
      balance,
      currency,
      breakdown: {
        income,
        dividends,
        expenses,
      },
      stale: anyStale(rowRates),
    }
  }

  async getSeniorBalance(
    seniorId: string,
    currency: BalanceCurrency = 'USD',
  ): Promise<BalanceResult> {
    const rates = await this.nbu.getRates()
    const allTxs = await this.db.db.select().from(nonDeletedTransactions)

    const bucket = (tx: LedgerRow): 'crypto' | 'paid' | 'platform' | 'expenses' | null => {
      const recipient = tx.recipientId ?? tx.receiverId
      if (tx.type === 'SENIOR_INCOME_CRYPTO' && recipient === seniorId) return 'crypto'
      if (tx.type === 'SENIOR_PAID' && recipient === seniorId) return 'paid'
      if (tx.type === 'SENIOR_INCOME' && tx.status === 'PAID' && recipient === seniorId)
        return 'platform'
      if (tx.type === 'EXPENSE' && tx.senderId === seniorId && tx.status === 'PAID')
        return 'expenses'
      return null
    }
    const rowRates = await holdingRowRates(
      allTxs,
      (tx) => bucket(tx) !== null,
      this.nbu,
      rates,
      'getSeniorBalance',
      currency,
    )

    let cryptoIncomeScaled = 0
    let paidIncomeScaled = 0
    let platformIncomeScaled = 0
    let expensesScaled = 0
    for (const tx of allTxs) {
      const key = bucket(tx)
      const amt = parseFloat(tx.amount)
      if (key === null || !Number.isFinite(amt)) continue
      const converted = toTarget(tx, amt, currency, rowRates, rates)
      if (key === 'crypto') {
        cryptoIncomeScaled += Math.round(converted * MONEY_SCALE)
      } else if (key === 'paid') {
        paidIncomeScaled += Math.round(converted * MONEY_SCALE)
      } else if (key === 'platform') {
        const share =
          tx.seniorSharePercent !== null ? converted * (tx.seniorSharePercent / 100) : converted
        platformIncomeScaled += Math.round(share * MONEY_SCALE)
      } else {
        expensesScaled += Math.round(converted * MONEY_SCALE)
      }
    }

    const cryptoIncome = cryptoIncomeScaled / MONEY_SCALE
    const paidIncome = paidIncomeScaled / MONEY_SCALE
    const platformIncome = platformIncomeScaled / MONEY_SCALE
    const expenses = expensesScaled / MONEY_SCALE
    const balance =
      (cryptoIncomeScaled + paidIncomeScaled + platformIncomeScaled - expensesScaled) / MONEY_SCALE
    return {
      balance,
      currency,
      breakdown: {
        crypto_income: cryptoIncome,
        paid_income: paidIncome,
        platform_income: platformIncome,
        expenses,
      },
      stale: anyStale(rowRates),
    }
  }

  async getTotalEarned(
    targetUserId: string,
    currency: BalanceCurrency = 'USD',
  ): Promise<{
    userId: string
    role: SessionUser['role']
    totalEarned: number
    currency: BalanceCurrency
    breakdown: Record<string, number>
    stale: boolean
  }> {
    const target = await this.db.db.query.users.findFirst({
      where: eq(users.id, targetUserId),
    })
    if (!target) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    const role = target.role as SessionUser['role']

    const rates = await this.nbu.getRates()
    const allTxs = await this.db.db.select().from(nonDeletedTransactions)

    const paidTxs = allTxs.filter((tx) => tx.status === 'PAID')

    const breakdownScaled: Record<string, number> = {}

    const add = (key: string, amount: number) => {
      breakdownScaled[key] = (breakdownScaled[key] ?? 0) + Math.round(amount * MONEY_SCALE)
    }

    const entries = (tx: LedgerRow): Array<readonly [string, number]> => {
      const recipient = tx.recipientId ?? tx.receiverId
      const out: Array<readonly [string, number]> = []
      if (role === 'JUNIOR' || role === 'HR') {
        if (tx.type === 'SALARY' && tx.receiverId === targetUserId) out.push(['salary', 1])
      } else if (role === 'SENIOR') {
        if (
          tx.type === 'SENIOR_INCOME' &&
          (tx.receiverId === targetUserId ||
            (tx.receiverId == null && tx.senderId === targetUserId))
        ) {
          out.push(['income', tx.seniorSharePercent !== null ? tx.seniorSharePercent / 100 : 1])
        }
      } else if (role === 'DROP') {
        if (tx.type === 'PAYOUT_DROP') {
          if (tx.receiverId === targetUserId) out.push(['payout', 1])
          if (tx.senderId === targetUserId) out.push(['payout', -1])
        } else if (tx.type === 'DROP_INCOME' && recipient === targetUserId && tx.senderId != null) {
          out.push(['income', 1])
        }
      } else if (role === 'ADMIN' || role === 'MANAGER') {
        const adminIncome =
          (tx.type === 'PAYOUT_ADMIN' ||
            tx.type === 'DIVIDEND_TO_ADMIN' ||
            tx.type === 'ADMIN_INCOME_CASH' ||
            tx.type === 'ADMIN_INCOME_CRYPTO') &&
          recipient === targetUserId
        const legacy = tx.periodMonth <= LEGACY_LAST_PERIOD_MONTH
        if (adminIncome && (role === 'ADMIN' || (target.adminUntil !== null && legacy))) {
          out.push(['admin_income', 1])
        }
        if (
          role === 'MANAGER' &&
          tx.type === 'MANAGER_PAYOUT' &&
          recipient === targetUserId &&
          !legacy
        ) {
          out.push(['manager_payout', 1])
        }
      }
      return out
    }
    const rowRates = await holdingRowRates(
      paidTxs,
      (tx) => entries(tx).length > 0,
      this.nbu,
      rates,
      'getTotalEarned',
      currency,
    )

    for (const tx of paidTxs) {
      const amt = parseFloat(tx.amount)
      if (!Number.isFinite(amt)) continue
      for (const [key, factor] of entries(tx)) {
        add(key, toTarget(tx, amt, currency, rowRates, rates) * factor)
      }
    }

    const totalEarnedScaled = Object.values(breakdownScaled).reduce((sum, v) => sum + v, 0)
    const totalEarned = totalEarnedScaled / MONEY_SCALE
    const breakdown: Record<string, number> = Object.fromEntries(
      Object.entries(breakdownScaled).map(([key, scaled]) => [key, scaled / MONEY_SCALE]),
    )

    return {
      userId: targetUserId,
      role,
      totalEarned,
      currency,
      breakdown,
      stale: anyStale(rowRates),
    }
  }

  async getSummary() {
    const SCALE = MONEY_SCALE

    const rates = await this.nbu.getRates()

    const allTxs = (await this.db.db.query.transactions.findMany({
      where: isNull(transactions.deletedAt),
      with: {
        sender: { columns: { displayName: true } },
        receiver: { columns: { displayName: true } },
        project: { columns: { name: true } },
      },
    })) as TxWithRelations[]

    const paid = allTxs.filter((tx) => tx.status === 'PAID')

    const closingTxRows = await this.db.db
      .select({ id: pendingObligations.closingTransactionId })
      .from(pendingObligations)
      .where(isNotNull(pendingObligations.closingTransactionId))
    const settlementTxIds = new Set(
      closingTxRows
        .map((r) => r.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    )

    const isIncome = (tx: TxWithRelations): boolean =>
      tx.type === 'ADMIN_INCOME' ||
      (tx.type === 'SENIOR_INCOME' && !settlementTxIds.has(tx.id)) ||
      tx.type === 'DROP_INCOME'
    const countsForTotals = (tx: TxWithRelations): boolean =>
      tx.status === 'PAID' && (isIncome(tx) || tx.type === 'EXPENSE' || tx.type === 'SALARY')

    const admins = await this.db.db.query.users.findMany({
      where: or(eq(users.role, 'ADMIN'), isNotNull(users.adminUntil)),
    })
    const legacyPaid = paid.filter((tx) => tx.periodMonth <= LEGACY_LAST_PERIOD_MONTH)
    const drops = await this.db.db.query.users.findMany({
      where: eq(users.role, 'DROP'),
    })
    const adminIds = new Set(admins.map((admin) => admin.id))
    const dropIds = new Set(drops.map((drop) => drop.id))
    const parties = (ids: ReadonlySet<string | null>, tx: TxWithRelations): string[] =>
      [tx.senderId, tx.receiverId].filter((id): id is string => ids.has(id))
    const rowRates = await holdingRowRates(
      allTxs,
      (tx) =>
        countsForTotals(tx) ||
        (tx.status === 'PAID' &&
          tx.periodMonth <= LEGACY_LAST_PERIOD_MONTH &&
          parties(adminIds, tx).some((id) => countsForHolding(tx, id))) ||
        parties(dropIds, tx).some((id) => countsForDropAggregate(tx, id)),
      this.nbu,
      rates,
      'getSummary',
    )
    const toBase = (tx: TxWithRelations): number =>
      convertToBase(
        parseFloat(tx.amount),
        tx.currency as BalanceCurrency,
        'USD',
        rowRates.get(tx) ?? rates,
      )

    const totalIncome =
      Math.round(
        paid.filter(isIncome).reduce((sum, tx) => sum + Math.round(toBase(tx) * SCALE), 0),
      ) / SCALE

    const totalExpenses =
      Math.round(
        paid
          .filter((tx) => tx.type === 'EXPENSE')
          .reduce((sum, tx) => sum + Math.round(toBase(tx) * SCALE), 0),
      ) / SCALE

    const totalSalaries =
      Math.round(
        paid
          .filter((tx) => tx.type === 'SALARY')
          .reduce((sum, tx) => sum + Math.round(toBase(tx) * SCALE), 0),
      ) / SCALE

    const adminBalances = admins.map((admin) => {
      const { balance, stale } = holdingBalance(legacyPaid, admin.id, rowRates, rates)
      return { userId: admin.id, displayName: admin.displayName, balance, stale }
    })

    const dropBalances = drops.map((drop) => {
      const aggregate = computeDropAggregate(
        { id: drop.id, displayName: drop.displayName, dropSharePercent: drop.dropSharePercent },
        allTxs,
        rates,
        rowRates,
      )
      return {
        userId: aggregate.userId,
        displayName: aggregate.displayName,
        balance: aggregate.balance,
        dropSharePercent: aggregate.dropSharePercent,
        pendingCount: aggregate.pendingCount,
        stale: aggregate.stale,
      }
    })

    const monthMap = new Map<
      string,
      { incomeScaled: number; expensesScaled: number; salariesScaled: number; stale: boolean }
    >()

    for (const tx of paid) {
      const month = transactionBusinessMonth(tx) // YYYY-MM
      if (!monthMap.has(month))
        monthMap.set(month, { incomeScaled: 0, expensesScaled: 0, salariesScaled: 0, stale: false })
      const entry = monthMap.get(month)!
      if (!countsForTotals(tx)) continue
      if (rowRates.get(tx)?.stale === true) entry.stale = true
      const amtScaled = Math.round(toBase(tx) * SCALE)

      if (isIncome(tx)) {
        entry.incomeScaled += amtScaled
      } else if (tx.type === 'EXPENSE') entry.expensesScaled += amtScaled
      else if (tx.type === 'SALARY') entry.salariesScaled += amtScaled
    }

    const monthly = Array.from(monthMap.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([month, v]) => {
        const income = v.incomeScaled / SCALE
        const expenses = v.expensesScaled / SCALE
        const salaries = v.salariesScaled / SCALE
        return {
          month,
          income,
          expenses,
          salaries,
          profit: (v.incomeScaled - v.expensesScaled - v.salariesScaled) / SCALE,
          stale: v.stale,
        }
      })

    return {
      totalIncome,
      totalExpenses,
      totalSalaries,
      netBalance: totalIncome - totalExpenses - totalSalaries,
      stale: pricedStale(allTxs, countsForTotals, rowRates),
      adminBalances,
      dropBalances,
      monthly,
    }
  }
}
