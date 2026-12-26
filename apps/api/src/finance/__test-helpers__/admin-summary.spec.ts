import type { ManagerFinanceSummaryDto } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { adminSummary, type AdminSummary } from './admin-summary'

/** The consumers only ever read as ADMIN, so none of them can show that the guard refuses. */
describe('adminSummary', () => {
  it('returns the ADMIN summary unchanged', async () => {
    const summary: AdminSummary = {
      totalIncome: 0,
      totalExpenses: 0,
      totalSalaries: 0,
      netBalance: 0,
      stale: false,
      adminBalances: [],
      dropBalances: [],
      monthly: [],
    }
    await expect(adminSummary(Promise.resolve(summary))).resolves.toBe(summary)
  })

  it('throws on the MANAGER summary', async () => {
    const summary: ManagerFinanceSummaryDto = {
      partnerAccount: {
        userId: '11111111-1111-4111-8111-111111111111',
        displayName: 'Manager',
        legacy: 0,
        earned: 0,
        inHand: 0,
        balance: 0,
        negative: false,
        stale: false,
        archived: false,
        drilldown: [],
        legacyBreakdown: null,
      },
    }
    await expect(adminSummary(Promise.resolve(summary))).rejects.toThrow(
      'expected the ADMIN summary shape',
    )
  })
})
