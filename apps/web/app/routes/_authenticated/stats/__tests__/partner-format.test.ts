/**
 * PR 9b (partner accounts web) — the pure helpers behind every partner-account figure
 * (`docs/design/partner-accounts.md` §3.4, §4.2, §9): sign, zero, unknown, `≈`, the drill-down
 * grouping and the marker exclusivity rule.
 */
import { describe, expect, it, beforeEach } from 'vitest'
import type { PartnerAccountDto } from '@crm/shared'
import { loadCatalog } from '@/test/i18n'
import {
  cutoffMonthLabel,
  formatPartnerAmount,
  groupDrilldown,
  isNegativeAmount,
  partnerStatus,
  sortAccounts,
} from '../components/partner-accounts/partner-format'

function account(over: Partial<PartnerAccountDto> = {}): PartnerAccountDto {
  return {
    userId: '00000000-0000-4000-8000-0000000000a1',
    displayName: 'Kostya',
    legacy: 100,
    earned: 50,
    inHand: 30,
    balance: 120,
    negative: false,
    stale: false,
    archived: false,
    drilldown: [],
    legacyBreakdown: null,
    ...over,
  }
}

describe('formatPartnerAmount (en)', () => {
  beforeEach(async () => {
    await loadCatalog('en')
  })

  it('positive: $ + grouping + exactly two decimals, no plus sign', () => {
    expect(formatPartnerAmount(1234.5)).toBe('1,234.50\u00a0USD')
  })

  it('negative: U+2212 minus before the $', () => {
    expect(formatPartnerAmount(-1234.56)).toBe('−1,234.56\u00a0USD')
  })

  it('zero, minus zero and |x| < 0.005 all render 0.00 USD, never −0.00 USD', () => {
    expect(formatPartnerAmount(0)).toBe('0.00\u00a0USD')
    expect(formatPartnerAmount(-0)).toBe('0.00\u00a0USD')
    expect(formatPartnerAmount(-0.004)).toBe('0.00\u00a0USD')
    expect(formatPartnerAmount(0.004)).toBe('0.00\u00a0USD')
  })

  it('rounds to cents before choosing the sign', () => {
    expect(formatPartnerAmount(-0.005)).toBe('−0.01\u00a0USD')
    expect(formatPartnerAmount(2.345)).toBe('2.35\u00a0USD')
  })

  it('approximate prefixes "≈ "', () => {
    expect(formatPartnerAmount(-10, { approximate: true })).toBe('≈ −10.00\u00a0USD')
  })

  it('null renders the Unknown label, never 0.00 USD (and never ≈)', () => {
    expect(formatPartnerAmount(null)).toBe('Unknown')
    expect(formatPartnerAmount(null, { approximate: true })).toBe('Unknown')
  })
})

describe('isNegativeAmount — negative only once rounded to cents', () => {
  it('matches the sign formatPartnerAmount prints', () => {
    expect(isNegativeAmount(-0.004)).toBe(false)
    expect(isNegativeAmount(-0.005)).toBe(true)
    expect(isNegativeAmount(-12)).toBe(true)
    expect(isNegativeAmount(0)).toBe(false)
    expect(isNegativeAmount(-0)).toBe(false)
    expect(isNegativeAmount(5)).toBe(false)
  })
})

describe('formatPartnerAmount (uk)', () => {
  it('uses the uk grouping and decimal comma, and the uk Unknown label', async () => {
    await loadCatalog('uk')
    expect(formatPartnerAmount(-7777)).toBe('\u22127\u00a0777,00\u00a0USD')
    expect(formatPartnerAmount(null)).toBe('Невідомо')
  })
})

describe('partnerStatus — marker exclusivity (§3.2)', () => {
  it('a known negative balance is negative and not unknown', () => {
    expect(partnerStatus(account({ balance: -5, negative: true }))).toEqual({
      negative: true,
      stale: false,
      unknown: false,
    })
  })

  it('an unknown balance is never negative, even if the DTO says so', () => {
    const s = partnerStatus(
      account({
        legacy: null,
        balance: null,
        negative: true,
        legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS',
      }),
    )
    expect(s).toEqual({ negative: false, stale: false, unknown: true })
  })

  it('keys unknown off legacyError as well as a null balance', () => {
    expect(
      partnerStatus(account({ legacyError: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS' })).unknown,
    ).toBe(true)
    expect(partnerStatus(account({ legacy: null })).unknown).toBe(true)
  })

  it('a null balance alone is unknown, even with a known legacy and no error', () => {
    expect(partnerStatus(account({ balance: null })).unknown).toBe(true)
  })

  // SO-1: negative follows the displayed cents, never the raw server flag.
  it('-0.004 prints 0.00 USD and is not negative, whatever the server flag says', () => {
    expect(partnerStatus(account({ balance: -0.004, negative: true })).negative).toBe(false)
  })

  it('-0.005 prints −0.01 USD and is negative, whatever the server flag says', () => {
    expect(partnerStatus(account({ balance: -0.005, negative: false })).negative).toBe(true)
  })

  it('stale passes through and co-exists with negative', () => {
    expect(partnerStatus(account({ stale: true, balance: -1, negative: true }))).toEqual({
      negative: true,
      stale: true,
      unknown: false,
    })
  })
})

describe('sortAccounts — active first, archived last, API order kept', () => {
  it('moves archived accounts to the end without reordering inside a group', () => {
    const a = account({ userId: 'a', archived: true })
    const b = account({ userId: 'b' })
    const c = account({ userId: 'c', archived: true })
    const d = account({ userId: 'd' })
    const input = [a, b, c, d]
    expect(sortAccounts(input).map((x) => x.userId)).toEqual(['b', 'd', 'a', 'c'])
    expect(input.map((x) => x.userId)).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('groupDrilldown (§4.2 item 3)', () => {
  const rows = [
    { projectId: 'p1', projectName: 'Alpha', periodMonth: '2026-12', earned: 10 },
    { projectId: 'p2', projectName: 'Beta', periodMonth: '2026-12', earned: 40 },
    { projectId: 'p1', projectName: 'Alpha', periodMonth: '2027-01', earned: 25 },
    { projectId: null, projectName: null, periodMonth: '2027-01', earned: 5 },
  ]

  beforeEach(async () => {
    await loadCatalog('en')
  })

  it('by project: sums per projectId, sorted by earned desc, null project labelled', () => {
    expect(groupDrilldown(rows, 'project')).toEqual([
      { key: 'p2', label: 'Beta', earned: 40 },
      { key: 'p1', label: 'Alpha', earned: 35 },
      { key: 'none', label: 'No project', earned: 5 },
    ])
  })

  it('by period: sums per month, newest first, month labelled by locale', () => {
    expect(groupDrilldown(rows, 'period')).toEqual([
      { key: '2027-01', label: 'January 2027', earned: 30 },
      { key: '2026-12', label: 'December 2026', earned: 50 },
    ])
  })

  // 0.70 + 0.105 is 0.8049999999999999 in floating point and would print 0.80, not the server's 0.81.
  it('sums money exactly', () => {
    const cents = [
      { projectId: 'p1', projectName: 'Alpha', periodMonth: '2026-12', earned: 0.7 },
      { projectId: 'p1', projectName: 'Alpha', periodMonth: '2026-12', earned: 0.105 },
    ]
    expect(groupDrilldown(cents, 'project')[0]!.earned).toBe(0.805)
    expect(groupDrilldown(cents, 'period')[0]!.earned).toBe(0.805)
  })

  it('empty rows give an empty list', () => {
    expect(groupDrilldown([], 'project')).toEqual([])
  })
})

describe('cutoffMonthLabel — "since / up to {month}" (§12 #20, #29, #30)', () => {
  it('uk: the genitive month without the «р.» suffix', () => {
    expect(cutoffMonthLabel('uk')).toBe('грудня 2026')
  })

  it('en: the plain month and year', () => {
    expect(cutoffMonthLabel('en')).toBe('December 2026')
  })
})
