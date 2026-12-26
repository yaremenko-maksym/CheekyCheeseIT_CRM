import { describe, expect, it } from 'vitest'

import {
  legacyLateRowSchema,
  managerFinanceSummarySchema,
  ownerHoldingSchema,
  partnerAccountDrilldownRowSchema,
  partnerAccountSchema,
  partnerAccountsListSchema,
} from './partner-accounts'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'

const drill = { projectId: U2, projectName: 'Alpha', periodMonth: '2026-12', earned: 3.3 }
const late = {
  transactionId: U2,
  userId: U1,
  type: 'SALARY',
  periodMonth: '2026-11',
  txDate: '2026-12-05',
  amount: '100',
  currency: 'USD',
  usd: -100,
}
const account = {
  userId: U1,
  displayName: 'K',
  legacy: 100,
  earned: 50,
  inHand: 30,
  balance: 120,
  negative: false,
  stale: false,
  archived: false,
  drilldown: [drill],
  legacyBreakdown: { ownerHoldingUsd: 300, partnerHoldingUsd: 100, lateRowCount: 1 },
  lateLegacyRows: [late],
}
const owner = { userId: U2, displayName: 'O', holdingAfterCutoff: -5, stale: true }
const uncounted = {
  transactionId: U2,
  type: 'EXPENSE',
  managerId: null,
  projectName: 'P',
  periodMonth: '2026-12',
  amount: '5.000000',
  currency: 'USD',
  reason: 'NO_SHARES',
}

describe('partner-account schemas (manager-role plan PR 9a)', () => {
  // `toEqual(input)` also proves no field is stripped: a parse returns only the declared keys.
  it('round-trip every declared field', () => {
    expect(partnerAccountDrilldownRowSchema.parse(drill)).toEqual(drill)
    expect(legacyLateRowSchema.parse(late)).toEqual(late)
    expect(partnerAccountSchema.parse(account)).toEqual(account)
    expect(ownerHoldingSchema.parse(owner)).toEqual(owner)
    const list = {
      accounts: [account],
      owners: [owner],
      uncountedRows: [uncounted, { ...uncounted, managerId: U2, reason: 'NO_MANAGER_SHARE' }],
    }
    expect(partnerAccountsListSchema.parse(list)).toEqual(list)
    expect(managerFinanceSummarySchema.parse({ partnerAccount: account })).toEqual({
      partnerAccount: account,
    })
  })

  it('an answer of an older API without uncountedRows is an empty list, not an error', () => {
    const list = { accounts: [account], owners: [owner] }
    expect(partnerAccountsListSchema.parse(list)).toEqual({ ...list, uncountedRows: [] })
  })

  it('lateLegacyRows is optional (a MANAGER viewer never gets them)', () => {
    const { lateLegacyRows: _omitted, ...own } = account
    expect(partnerAccountSchema.parse(own)).toEqual(own)
  })

  it('a drill-down row may have no project', () => {
    const row = { ...drill, projectId: null, projectName: null }
    expect(partnerAccountDrilldownRowSchema.parse(row)).toEqual(row)
  })

  it.each([
    '2026-1',
    '2026-123',
    'x2026-12',
    '2026-12x',
    '202-12',
    'abcd-12',
    '2026-ab',
    '2026/12',
  ])('rejects the period %s (YYYY-MM only)', (periodMonth) => {
    expect(partnerAccountDrilldownRowSchema.safeParse({ ...drill, periodMonth }).success).toBe(
      false,
    )
    expect(legacyLateRowSchema.safeParse({ ...late, periodMonth }).success).toBe(false)
  })

  // SO-1: an ambiguous legacy owner degrades this one account, never the response.
  it('a degraded account: legacy and balance null with the reason; any other reason is refused', () => {
    const degraded = {
      ...account,
      legacy: null,
      balance: null,
      negative: false,
      legacyBreakdown: null,
      legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS' as const,
    }
    expect(partnerAccountSchema.parse(degraded)).toEqual(degraded)
    expect(partnerAccountSchema.safeParse({ ...degraded, legacyError: 'OTHER' }).success).toBe(
      false,
    )
  })

  it('archived is a required boolean (PR 9b Q1)', () => {
    expect(partnerAccountSchema.parse({ ...account, archived: true }).archived).toBe(true)
    const { archived: _a, ...noArchived } = account
    expect(partnerAccountSchema.safeParse(noArchived).success).toBe(false)
  })

  // PR 9b (SO2-3 of #1607): `legacy` and `balance` are null exactly when `legacyError` is set, so
  // the web keys "unknown" off one consistent shape.
  it.each([
    ['legacy null without a reason', { legacy: null, balance: null }],
    ['balance null without a reason', { balance: null }],
    [
      'legacy null, balance known, with the reason',
      {
        legacy: null,
        legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
      },
    ],
    ['a reason with both figures known', { legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS' }],
    [
      'a reason with legacy known and balance null',
      {
        balance: null,
        legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
      },
    ],
  ])('refuses an inconsistent unknown state: %s', (_label, patch) => {
    const result = partnerAccountSchema.safeParse({ ...account, ...patch })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]).toMatchObject({
      code: 'custom',
      message: 'legacy and balance must be null exactly when legacyError is set',
    })
  })

  // Former partner history §5.2: the breakdown behind a computed legacy figure, null otherwise.
  it('legacyBreakdown is a required nullable; it never rides with an unknown legacy', () => {
    expect(partnerAccountSchema.parse({ ...account, legacyBreakdown: null }).legacyBreakdown).toBe(
      null,
    )
    const { legacyBreakdown: _lb, ...noBreakdown } = account
    expect(partnerAccountSchema.safeParse(noBreakdown).success).toBe(false)
    const result = partnerAccountSchema.safeParse({
      ...account,
      legacy: null,
      balance: null,
      legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        code: 'custom',
        message: 'legacyBreakdown is set only with a known legacy figure',
      }),
    ])
  })

  it('rejects a missing figure', () => {
    const { balance: _b, ...noBalance } = account
    expect(partnerAccountSchema.safeParse(noBalance).success).toBe(false)
    expect(ownerHoldingSchema.safeParse({ ...owner, holdingAfterCutoff: undefined }).success).toBe(
      false,
    )
  })
})
