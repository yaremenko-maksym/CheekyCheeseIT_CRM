import { describe, expect, it } from 'vitest'

import { transactionTypeEnum } from '../database/schema'
import {
  PROFIT_TYPE_RULE,
  classifyRow,
  isProfitRowCounted,
  type ProfitClass,
  type ProfitRowFacts,
  type TransactionType,
  typesWithRule,
} from './profit-layer'

/**
 * Manager-role plan PR 6 (design §4.2): the row classifier. Table-driven over EVERY
 * `transaction_type` value (Review Focus 1-2) and every EXPENSE / SALARY sub-case (AC 2).
 * Expected classes are written out by hand from the plan's AC 1 / AC 2 lists, not derived from
 * the map under test.
 */

const facts = (type: TransactionType, extra: Partial<ProfitRowFacts> = {}): ProfitRowFacts => ({
  type,
  expenseScope: null,
  receiverRole: null,
  managerId: null,
  closesObligation: false,
  ...extra,
})

// Every enum value with its expected class for a plain row (no scope, no receiver, not closing).
const EXPECTED_PLAIN: Record<TransactionType, ProfitClass> = {
  ADMIN_INCOME: 'PROFIT_INCOME',
  SENIOR_INCOME: 'PROFIT_INCOME',
  EXPENSE: 'NEVER', // legacy row without a scope: read as GENERAL
  SALARY: 'NEVER', // no receiver, no manager snapshot
  ADMIN_TRANSFER: 'CASH',
  PAYOUT: 'CASH',
  PAYOUT_ADMIN: 'NEVER',
  DROP_INCOME: 'PROFIT_INCOME',
  PAYOUT_DROP: 'CASH',
  PAYOUT_CONFIRMED: 'CASH',
  TOV_INCOME: 'NEVER',
  SENIOR_PENDING_PAYOUT: 'CASH',
  SENIOR_PAID: 'CASH',
  ADMIN_INCOME_CASH: 'PROFIT_INCOME',
  ADMIN_INCOME_CRYPTO: 'PROFIT_INCOME',
  SENIOR_INCOME_CRYPTO: 'NEVER',
  DIVIDEND_TO_ADMIN: 'NEVER',
  DIVIDEND_TAX: 'NEVER',
  COMPANY_DEPOSIT: 'NEVER',
  DROP_PENDING_PAYOUT: 'CASH',
}

describe('PROFIT_TYPE_RULE — exhaustive over transaction_type (AC 4)', () => {
  it('has exactly one entry per enum value', () => {
    expect(Object.keys(PROFIT_TYPE_RULE).sort()).toEqual([...transactionTypeEnum.enumValues].sort())
  })

  it('maps EXPENSE and SALARY to their row-level rules', () => {
    expect(PROFIT_TYPE_RULE.EXPENSE).toBe('BY_EXPENSE_SCOPE')
    expect(PROFIT_TYPE_RULE.SALARY).toBe('BY_SALARY_RECEIVER')
  })

  it('typesWithRule lists the types of one rule, in enum order', () => {
    expect(typesWithRule('PROFIT_INCOME')).toEqual([
      'ADMIN_INCOME',
      'SENIOR_INCOME',
      'DROP_INCOME',
      'ADMIN_INCOME_CASH',
      'ADMIN_INCOME_CRYPTO',
    ])
    expect(typesWithRule('BY_EXPENSE_SCOPE')).toEqual(['EXPENSE'])
    expect(typesWithRule('PROFIT_SALARY')).toEqual([])
  })
})

describe('classifyRow — every type, plain row (AC 1)', () => {
  it.each(transactionTypeEnum.enumValues.map((t) => [t, EXPECTED_PLAIN[t]] as const))(
    '%s -> %s',
    (type, expected) => {
      expect(classifyRow(facts(type))).toBe(expected)
    },
  )
})

describe('classifyRow — a row that closes an obligation is cash, whatever its type (AC 1)', () => {
  it.each(transactionTypeEnum.enumValues.map((t) => [t] as const))('%s closing -> CASH', (type) => {
    expect(
      classifyRow(
        facts(type, {
          closesObligation: true,
          expenseScope: 'PROJECT',
          receiverRole: 'JUNIOR',
          managerId: 'm',
        }),
      ),
    ).toBe('CASH')
  })
})

describe('classifyRow — EXPENSE by scope (AC 2)', () => {
  it.each([
    ['PROJECT', 'PROFIT_EXPENSE'],
    ['GENERAL', 'NEVER'],
    ['MANAGER_SETTLEMENT', 'SETTLEMENT_EXPENSE'],
    [null, 'NEVER'],
  ] as const)('scope %s -> %s', (expenseScope, expected) => {
    expect(classifyRow(facts('EXPENSE', { expenseScope }))).toBe(expected)
  })

  it('a legacy project-tagged expense without a scope stays out (no snapshot to charge)', () => {
    expect(classifyRow(facts('EXPENSE', { expenseScope: null, managerId: null }))).toBe('NEVER')
  })

  it('the scope of a non-EXPENSE row is ignored', () => {
    expect(classifyRow(facts('ADMIN_TRANSFER', { expenseScope: 'PROJECT' }))).toBe('CASH')
    expect(classifyRow(facts('DIVIDEND_TAX', { expenseScope: 'MANAGER_SETTLEMENT' }))).toBe('NEVER')
  })
})

describe('classifyRow — SALARY by receiver (AC 2)', () => {
  it.each([
    ['JUNIOR', null, 'PROFIT_SALARY'],
    ['JUNIOR', 'm', 'PROFIT_SALARY'],
    ['HR', null, 'NEVER'],
    ['SENIOR', null, 'NEVER'],
    ['DROP', null, 'NEVER'],
    ['ADMIN', null, 'NEVER'],
    ['MANAGER', null, 'NEVER'],
    [null, null, 'NEVER'],
    // The manager snapshot is written only on a junior's salary (PR 5c), so it keeps the row a
    // junior salary after the receiver changes role or is deleted.
    ['HR', 'm', 'PROFIT_SALARY'],
    [null, 'm', 'PROFIT_SALARY'],
  ] as const)('receiver %s, manager %s -> %s', (receiverRole, managerId, expected) => {
    expect(classifyRow(facts('SALARY', { receiverRole, managerId }))).toBe(expected)
  })

  it('a JUNIOR receiver on a non-SALARY row does not make it profit', () => {
    expect(classifyRow(facts('PAYOUT', { receiverRole: 'JUNIOR', managerId: 'm' }))).toBe('CASH')
  })
})

describe('isProfitRowCounted — accepted / not soft-deleted (AC 3, AC 6)', () => {
  const live = null
  const deleted = new Date('2026-12-10T00:00:00Z')

  it.each([
    ['PROFIT_INCOME', 'VALIDATED', live, true],
    ['PROFIT_INCOME', 'PENDING_PAYMENT', live, true],
    ['PROFIT_INCOME', 'PAID', live, true],
    ['PROFIT_INCOME', 'PENDING', live, false],
    ['PROFIT_INCOME', 'REJECTED', live, false],
    ['PROFIT_INCOME', 'LOCKED', live, false],
    ['PROFIT_INCOME', 'PENDING_CASH_CONFIRM', live, false],
    ['PROFIT_INCOME', 'PAID', deleted, false],
    ['PROFIT_EXPENSE', 'PAID', live, true],
    ['PROFIT_EXPENSE', 'PENDING', live, false],
    ['SETTLEMENT_EXPENSE', 'PAID', live, true],
    ['SETTLEMENT_EXPENSE', 'PENDING', live, false],
    ['SETTLEMENT_EXPENSE', 'PAID', deleted, false],
    // Design §4.2: a junior salary counts when booked, not when paid.
    ['PROFIT_SALARY', 'PENDING', live, true],
    ['PROFIT_SALARY', 'PAID', live, true],
    ['PROFIT_SALARY', 'PENDING', deleted, false],
    ['PROFIT_SALARY', 'REJECTED', live, false],
    ['CASH', 'PAID', live, false],
    ['NEVER', 'PAID', live, false],
  ] as const)('%s %s deleted=%s -> %s', (cls, status, deletedAt, expected) => {
    expect(isProfitRowCounted(cls, { status, deletedAt })).toBe(expected)
  })
})
