/**
 * PR #1521 (ACCOUNTANT removed): `getTotalEarned` counts a PAID SALARY row
 * only for the two salary roles, JUNIOR and HR. Every other role, and a role
 * the code does not know, earns nothing from a SALARY row.
 */
import { describe, expect, it } from 'vitest'
import { HttpException } from '@nestjs/common'
import { captureRejection } from '../common/testing/capture-rejection'
import type { Role } from '@crm/shared'
import { BalanceService } from './balance.service'

const TARGET_ID = 'target-user-1'

/** The refusal is a 403 carrying the `FORBIDDEN_INSUFFICIENT_ROLE` code, never a bare 403. */
async function expectRoleRefusal(role: string): Promise<void> {
  const err = await captureRejection(() =>
    makeSalaryEarnedSvc(role).getTotalEarned(TARGET_ID, 'USD'),
  )
  expect(err).toBeInstanceOf(HttpException)
  expect((err as HttpException).getStatus()).toBe(403)
  expect((err as HttpException).getResponse()).toMatchObject({
    code: 'FORBIDDEN_INSUFFICIENT_ROLE',
  })
}

function makeSalaryEarnedSvc(role: string): BalanceService {
  const salaryRow = {
    id: 'tx-salary-1',
    type: 'SALARY',
    status: 'PAID',
    amount: '500',
    currency: 'USD',
    senderId: null,
    receiverId: TARGET_ID,
    recipientId: null,
    projectId: null,
    seniorSharePercent: null,
    fundingSource: null,
  }
  const drizzleClient = {
    query: {
      users: {
        findFirst: async () => ({ id: TARGET_ID, role, displayName: 'Target' }),
      },
    },
    select: () => ({ from: () => ({ where: async () => [salaryRow] }) }),
  }
  const db = { db: drizzleClient } as never
  const nbu = {
    getRates: async () => ({
      usdUah: '40.0000',
      usdtUah: '40.0000',
      eurUah: '44.0000',
      date: '20260531',
    }),
  } as never
  return new BalanceService(db, nbu)
}

describe('BalanceService.getTotalEarned — SALARY counts only for JUNIOR and HR', () => {
  it.each(['JUNIOR', 'HR'])('%s: a PAID SALARY to them is earned', async (role) => {
    const result = await makeSalaryEarnedSvc(role).getTotalEarned(TARGET_ID, 'USD')
    expect(result.totalEarned).toBe(500)
    expect(result.breakdown.salary).toBe(500)
  })

  it.each(['SENIOR', 'DROP', 'ADMIN'])('%s: a SALARY row to them is not earned', async (role) => {
    const result = await makeSalaryEarnedSvc(role).getTotalEarned(TARGET_ID, 'USD')
    expect(result.totalEarned).toBe(0)
    expect(result.breakdown.salary).toBeUndefined()
  })
})

/**
 * Manager-role plan PR 2 (AC 3, AC 4): a role without its own branch is refused with 403 instead
 * of a silent 0. MANAGER has a branch since PR 9a (a SALARY row is not his). `Record<Role, …>` makes a
 * new role fail typecheck here until its outcome is decided.
 */
describe('BalanceService.getTotalEarned — exhaustive role outcome (default-deny)', () => {
  const OUTCOME: Record<Role, 'salary' | 'zero' | 'forbidden'> = {
    ADMIN: 'zero',
    SENIOR: 'zero',
    JUNIOR: 'salary',
    HR: 'salary',
    DROP: 'zero',
    MANAGER: 'zero',
  }

  const entries = Object.entries(OUTCOME)

  it.each(entries.filter(([, o]) => o !== 'forbidden'))('%s → %s', async (role, outcome) => {
    const result = await makeSalaryEarnedSvc(role).getTotalEarned(TARGET_ID, 'USD')
    expect(result.role).toBe(role)
    expect(result.totalEarned).toBe(outcome === 'salary' ? 500 : 0)
  })

  it.each(entries.filter(([, o]) => o === 'forbidden'))('%s → %s (403)', async (role) => {
    await expectRoleRefusal(role)
  })

  it.each(['ACCOUNTANT', 'GUEST'])('%s (not a role) → 403, never a silent 0', async (role) => {
    await expectRoleRefusal(role)
  })
})
