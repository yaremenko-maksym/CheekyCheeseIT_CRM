/**
 * Manager-role plan PR 5c — expense category / scope on `createExpenseSchema` and the ADMIN-only
 * row-level manager attribution body. Hand-written literals only.
 */
import { describe, expect, it } from 'vitest'
import { expenseCategorySchema, expenseScopeSchema, managerSharePercentSourceSchema } from './enums'
import { createExpenseSchema } from './income'
import { transactionManagerAttributionBodySchema } from './manager-share'

const PROJECT = 'a0000000-0000-4000-8000-000000000001'
const MANAGER = 'a0000000-0000-4000-8000-000000000002'
const BASE = {
  idempotencyKey: 'a0000000-0000-4000-8000-000000000003',
  amount: 10,
  currency: 'USD',
  category: 'Bank fee',
  receiptExternalUrl: 'https://example.com/receipt/1',
}

const parses = (extra: Record<string, unknown>) =>
  createExpenseSchema.safeParse({ ...BASE, ...extra }).success

/** The scope issues of a refused payload, as `code path: message`. */
const scopeIssues = (extra: Record<string, unknown>) => {
  const r = createExpenseSchema.safeParse({ ...BASE, ...extra })
  return r.success ? [] : r.error.issues.map((i) => `${i.code} ${i.path.join('.')}: ${i.message}`)
}

describe('expense enums', () => {
  it('expenseCategorySchema', () => {
    expect(expenseCategorySchema.options).toEqual([
      'CURRENCY_CONVERSION',
      'TRANSFER_FEE',
      'TAX',
      'OTHER',
    ])
  })

  it('expenseScopeSchema', () => {
    expect(expenseScopeSchema.options).toEqual(['PROJECT', 'GENERAL', 'MANAGER_SETTLEMENT'])
  })

  it('managerSharePercentSourceSchema gains ADMIN (a percent set by ADMIN on the row)', () => {
    expect(managerSharePercentSourceSchema.options).toEqual([
      'PROJECT',
      'TEAM',
      'USER_DEFAULT',
      'ADMIN',
    ])
  })
})

describe('createExpenseSchema — scope', () => {
  it('accepts the payload the web form sends today (no scope, no category)', () => {
    expect(parses({})).toBe(true)
  })

  it('accepts a category', () => {
    expect(parses({ expenseCategory: 'TAX' })).toBe(true)
    expect(parses({ expenseCategory: 'BRIBE' })).toBe(false)
  })

  it('GENERAL takes no project and no manager', () => {
    expect(parses({ expenseScope: 'GENERAL' })).toBe(true)
    expect(parses({ expenseScope: 'GENERAL', projectId: PROJECT })).toBe(false)
    expect(parses({ expenseScope: 'GENERAL', managerId: MANAGER })).toBe(false)
  })

  it('no scope takes no project and no manager (it is GENERAL)', () => {
    expect(parses({ projectId: PROJECT })).toBe(false)
    expect(parses({ managerId: MANAGER })).toBe(false)
  })

  it('PROJECT requires a project and takes no manager', () => {
    expect(parses({ expenseScope: 'PROJECT', projectId: PROJECT })).toBe(true)
    expect(parses({ expenseScope: 'PROJECT' })).toBe(false)
    expect(parses({ expenseScope: 'PROJECT', projectId: PROJECT, managerId: MANAGER })).toBe(false)
  })

  it('MANAGER_SETTLEMENT requires a manager and takes no project', () => {
    expect(parses({ expenseScope: 'MANAGER_SETTLEMENT', managerId: MANAGER })).toBe(true)
    expect(parses({ expenseScope: 'MANAGER_SETTLEMENT' })).toBe(false)
    expect(
      parses({ expenseScope: 'MANAGER_SETTLEMENT', managerId: MANAGER, projectId: PROJECT }),
    ).toBe(false)
  })

  it('names the field and the rule it broke', () => {
    expect(scopeIssues({ expenseScope: 'PROJECT' })).toEqual([
      'custom projectId: PROJECT scope requires projectId',
    ])
    expect(scopeIssues({ projectId: PROJECT })).toEqual([
      'custom projectId: Only PROJECT scope takes projectId',
    ])
    expect(scopeIssues({ expenseScope: 'MANAGER_SETTLEMENT' })).toEqual([
      'custom managerId: MANAGER_SETTLEMENT scope requires managerId',
    ])
    expect(scopeIssues({ expenseScope: 'GENERAL', managerId: MANAGER })).toEqual([
      'custom managerId: Only MANAGER_SETTLEMENT scope takes managerId',
    ])
  })

  it('refuses a non-uuid project or manager', () => {
    expect(parses({ expenseScope: 'PROJECT', projectId: 'p1' })).toBe(false)
    expect(parses({ expenseScope: 'MANAGER_SETTLEMENT', managerId: 'm1' })).toBe(false)
  })
})

describe('transactionManagerAttributionBodySchema', () => {
  const ok = (body: unknown) => transactionManagerAttributionBodySchema.safeParse(body).success

  it('accepts a manager with a percent, and a full clear', () => {
    expect(ok({ managerId: MANAGER, managerSharePercent: 50 })).toBe(true)
    expect(ok({ managerId: null, managerSharePercent: null })).toBe(true)
    expect(ok({ managerId: MANAGER, managerSharePercent: null })).toBe(true)
  })

  it('refuses a percent without a manager, naming the percent', () => {
    const r = transactionManagerAttributionBodySchema.safeParse({
      managerId: null,
      managerSharePercent: 10,
    })
    expect(r.success).toBe(false)
    expect(r.error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`)).toEqual([
      'managerSharePercent: A percent requires a manager',
    ])
  })

  it('bounds the percent to a whole 0-100', () => {
    expect(ok({ managerId: MANAGER, managerSharePercent: 0 })).toBe(true)
    expect(ok({ managerId: MANAGER, managerSharePercent: 100 })).toBe(true)
    expect(ok({ managerId: MANAGER, managerSharePercent: 101 })).toBe(false)
    expect(ok({ managerId: MANAGER, managerSharePercent: -1 })).toBe(false)
    expect(ok({ managerId: MANAGER, managerSharePercent: 1.5 })).toBe(false)
  })

  it('requires both keys and refuses unknown ones', () => {
    expect(ok({ managerId: MANAGER })).toBe(false)
    expect(ok({ managerSharePercent: 5 })).toBe(false)
    expect(ok({ managerId: MANAGER, managerSharePercent: 5, extra: 1 })).toBe(false)
    expect(ok({ managerId: 'nope', managerSharePercent: 5 })).toBe(false)
  })
})
